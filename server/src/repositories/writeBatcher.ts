/** What a batcher did since its statistics were last taken. */
export interface WriteBatcherStats {
  /** Submissions rejected because their write failed. */
  failedSubmissions: number;
  /** Most rows that were waiting for a write at one moment. */
  maxPendingRows: number;
  /** Longest single flush, in milliseconds. */
  maxWriteMs: number;
  /** Most rows a single flush carried. */
  maxWriteRows: number;
  /** Submissions rejected because the buffer was full. */
  refusedSubmissions: number;
  /** Rows written. */
  rows: number;
  /** Shared flushes that failed on their rows and were repeated per submission. */
  splitWrites: number;
  /** Submissions written. */
  submissions: number;
  /** Time spent in flushes, in milliseconds. */
  writeMs: number;
  /** Flushes run, failed ones included. */
  writes: number;
}

export interface WriteBatcher<Row, Result> {
  /**
   * Resolves once no write is running or waiting. Submissions made in the
   * meantime are waited for too, so stop submitting before draining.
   */
  drain(): Promise<void>;
  /**
   * Resolves once the rows are written, with one result per row in order.
   * Rejects when the write fails or the buffer is full; nothing of the
   * submission is written then.
   */
  submit(rows: readonly Row[]): Promise<Result[]>;
  /** Returns the statistics gathered since the previous call and starts over. */
  takeStats(): WriteBatcherStats;
}

export interface WriteBatcherOptions<Row, Result> {
  /** Writes the rows in one statement and reports one result per row, in order. */
  flush(rows: readonly Row[]): Promise<Result[]>;
  /**
   * Whether a failed flush may have been caused by its rows. Only then is a
   * shared write repeated per submission; any other failure would only be
   * repeated once for each of them.
   */
  isRowFault(error: unknown): boolean;
  /** A flush takes whole submissions up to this many rows, and at least one. */
  maxBatchRows: number;
  /** Flushes that may run at the same time. */
  maxConcurrentWrites: number;
  /** Rows that may wait for a flush before `submit` rejects. */
  maxPendingRows: number;
}

/** A submission was refused because too many rows were already waiting. */
export class WriteBufferFullError extends Error {
  constructor() {
    super("write buffer is full");
    this.name = "WriteBufferFullError";
  }
}

interface Submission<Row, Result> {
  reject(error: unknown): void;
  resolve(results: Result[]): void;
  rows: readonly Row[];
}

/**
 * Merges concurrent submissions into shared writes, so a burst of small
 * requests costs one statement and one commit instead of one each.
 *
 * There is no timer. A submission that finds a writer free is written at
 * once; those that arrive while every writer is busy wait for one and then go
 * out together. Batches therefore grow with load and an idle server adds no
 * delay.
 */
export function createWriteBatcher<Row, Result>(
  options: WriteBatcherOptions<Row, Result>,
): WriteBatcher<Row, Result> {
  const pending: Array<Submission<Row, Result>> = [];
  let pendingRows = 0;
  let writing = 0;
  let drainWaiters: Array<() => void> = [];
  let stats = emptyStats();

  async function flush(batch: Array<Submission<Row, Result>>): Promise<void> {
    const rows = batch.flatMap((submission) => submission.rows);
    const startedAt = performance.now();
    const recordWrite = (): void => {
      const elapsedMs = performance.now() - startedAt;
      stats.writes += 1;
      stats.writeMs += elapsedMs;
      stats.maxWriteMs = Math.max(stats.maxWriteMs, elapsedMs);
    };

    try {
      const results = await options.flush(rows);
      recordWrite();
      stats.rows += rows.length;
      stats.submissions += batch.length;
      stats.maxWriteRows = Math.max(stats.maxWriteRows, rows.length);
      let offset = 0;
      for (const submission of batch) {
        const end = offset + submission.rows.length;
        submission.resolve(results.slice(offset, end));
        offset = end;
      }
    } catch (error) {
      recordWrite();
      if (batch.length === 1 || !options.isRowFault(error)) {
        stats.failedSubmissions += batch.length;
        batch.forEach((submission) => submission.reject(error));
        return;
      }
      stats.splitWrites += 1;
      // One submission's rows failed the shared statement. Written apart,
      // only that submission fails and the others' callers are not made to
      // retry for it.
      for (const submission of batch) {
        await flush([submission]);
      }
    }
  }

  function startWrites(): void {
    while (writing < options.maxConcurrentWrites && pending.length > 0) {
      let count = 0;
      let rows = 0;
      for (const submission of pending) {
        if (count > 0 && rows + submission.rows.length > options.maxBatchRows) {
          break;
        }
        count += 1;
        rows += submission.rows.length;
      }
      pendingRows -= rows;
      writing += 1;
      void flush(pending.splice(0, count)).then(() => {
        writing -= 1;
        startWrites();
        if (writing === 0) {
          const waiters = drainWaiters;
          drainWaiters = [];
          waiters.forEach((resolve) => resolve());
        }
      });
    }
  }

  return {
    drain() {
      return writing === 0
        ? Promise.resolve()
        : new Promise((resolve) => drainWaiters.push(resolve));
    },

    submit(rows) {
      if (rows.length === 0) {
        return Promise.resolve([]);
      }
      if (pendingRows + rows.length > options.maxPendingRows) {
        stats.refusedSubmissions += 1;
        return Promise.reject(new WriteBufferFullError());
      }

      return new Promise((resolve, reject) => {
        pending.push({ reject, resolve, rows });
        pendingRows += rows.length;
        startWrites();
        stats.maxPendingRows = Math.max(stats.maxPendingRows, pendingRows);
      });
    },

    takeStats() {
      const taken = stats;
      // Rows still waiting count toward the next interval's depth.
      stats = { ...emptyStats(), maxPendingRows: pendingRows };
      return taken;
    },
  };
}

function emptyStats(): WriteBatcherStats {
  return {
    failedSubmissions: 0,
    maxPendingRows: 0,
    maxWriteMs: 0,
    maxWriteRows: 0,
    refusedSubmissions: 0,
    rows: 0,
    splitWrites: 0,
    submissions: 0,
    writeMs: 0,
    writes: 0,
  };
}
