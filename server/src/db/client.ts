import { Pool, type PoolConfig, type QueryConfig } from "pg";

/** `QueryConfig` with node-postgres's per-query `query_timeout` override. */
export interface TimedQueryConfig extends QueryConfig {
  query_timeout: number;
}

/**
 * Builds a pg `QueryConfig` with a per-query `query_timeout` override.
 * `@types/pg` omits `query_timeout` from `QueryConfig`, though `pg` reads it
 * on every query.
 */
export function queryWithTimeout(
  text: string,
  timeoutMs: number,
  values?: unknown[],
): TimedQueryConfig {
  return values === undefined
    ? { query_timeout: timeoutMs, text }
    : { query_timeout: timeoutMs, text, values };
}

/**
 * Delay before the OS starts TCP keepalive probes on a quiet connection.
 * Because `pg-pool`'s default `idleTimeoutMillis` is 10 s, idle clients are
 * normally evicted before probes run; keepalive still covers quiet sockets
 * waiting on a long-running query (such as metric fold), while active queries
 * whose socket goes silent without a close are bounded by `query_timeout`.
 */
export const DEFAULT_KEEP_ALIVE_INITIAL_DELAY_MS = 10_000;

/**
 * Maximum time `pg-pool` waits to acquire a client or complete a new TCP +
 * PostgreSQL startup handshake. Bounds recovery when a replacement connection
 * accepts TCP after a VM suspend but stalls before startup completes.
 */
export const DEFAULT_CONNECTION_TIMEOUT_MS = 30_000;

/**
 * Client-side `query_timeout` tiers shared across server pools and
 * long-running statements. New long statements should pick one of these tiers
 * rather than defining an ad-hoc timeout constant.
 */
export const QUERY_TIMEOUT_MS = {
  /** Default ceiling for interactive queries on the main pool. */
  interactive: 120_000,
  /** Short ceiling for single-flight background loops (e.g. webhook delivery). */
  loop: 15_000,
  /** Bulk `metric_event` mutations/cascades, fold lock waits, and daily raw scans. */
  bulk: 30 * 60 * 1000,
  /** Single-day metric fold aggregate + delete statement. */
  fold: 2 * 60 * 60 * 1000,
} as const;

/** Message node-postgres attaches to its client-side `query_timeout` error. */
export const QUERY_READ_TIMEOUT_MESSAGE = "Query read timeout";

/** The slice of the runtime logger the pool needs. */
export interface DatabasePoolLogger {
  debug(context: Record<string, unknown>, message: string): void;
  warn(context: Record<string, unknown>, message: string): void;
}

export interface DatabasePoolOptions {
  connectionString: string;
  /**
   * Give up on acquiring a pooled client or completing a new connection
   * handshake within this many ms. Defaults to 30 s.
   */
  connectionTimeoutMillis?: number;
  /** Where dropped connections are reported. Defaults to `console.warn`. */
  logger?: DatabasePoolLogger;
  max?: number;
  /**
   * Client-side `query_timeout` for every query on this pool, in ms. Rejects
   * a query whose socket goes silent without a close; does not cancel work on
   * Postgres, so long-running pools should pass a larger value or omit it.
   */
  queryTimeoutMs?: number;
  searchPath?: string[];
  /** Server-side `statement_timeout` for every connection of this pool, in ms. */
  statementTimeoutMs?: number;
}

export type DatabasePool = Pool;

export function createDatabasePool(options: DatabasePoolOptions): DatabasePool {
  const config: PoolConfig = {
    connectionString: options.connectionString,
    connectionTimeoutMillis:
      options.connectionTimeoutMillis ?? DEFAULT_CONNECTION_TIMEOUT_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: DEFAULT_KEEP_ALIVE_INITIAL_DELAY_MS,
    max: options.max,
    query_timeout: options.queryTimeoutMs,
    statement_timeout: options.statementTimeoutMs,
  };

  const searchPath = serializeSearchPath(options.searchPath);
  if (searchPath) {
    config.options = `-c search_path=${searchPath}`;
  }

  const pool = new Pool(config);
  attachConnectionErrorListeners(pool, options.logger ?? consoleLogger);
  return pool;
}

/**
 * True when `error` (or any error in its `cause` chain) came from
 * node-postgres's client-side `query_timeout`.
 */
export function isQueryTimeoutError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current instanceof Error && !seen.has(current)) {
    if (current.message === QUERY_READ_TIMEOUT_MESSAGE) {
      return true;
    }
    seen.add(current);
    current = current.cause;
  }

  return false;
}

/**
 * pg emits `error` on a client whose connection drops, even when the running
 * query also rejects. Unlistened, that event exits the process.
 */
function attachConnectionErrorListeners(
  pool: Pool,
  logger: DatabasePoolLogger,
): void {
  // Idle clients: pg-pool has already removed the client when this fires.
  pool.on("error", (error) => {
    logger.warn(
      {
        event: "db_pool.connection_error",
        ...describeError(error),
        totalCount: pool.totalCount,
        idleCount: pool.idleCount,
        waitingCount: pool.waitingCount,
      },
      "database connection dropped",
    );
  });

  // Checked-out clients: the query that was using the connection fails on its
  // own and pg-pool drops the client on release; this only keeps the process up.
  pool.on("connect", (client) => {
    client.on("error", (error) => {
      logger.debug(
        { event: "db_client.connection_error", ...describeError(error) },
        "database client connection dropped",
      );
    });
  });
}

// Never log the error itself: pg-pool sets `error.client` to the pg client.
function describeError(error: Error): { message: string; code?: string } {
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? { message: error.message, code } : { message: error.message };
}

const consoleLogger: DatabasePoolLogger = {
  debug() {},
  warn(context, message) {
    console.warn(message, context);
  },
};

function serializeSearchPath(searchPath: string[] | undefined): string | undefined {
  if (!searchPath || searchPath.length === 0) {
    return undefined;
  }

  return searchPath.map(quoteIdentifier).join(",");
}

function quoteIdentifier(identifier: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new Error(`Invalid PostgreSQL identifier: ${identifier}`);
  }

  return `"${identifier}"`;
}
