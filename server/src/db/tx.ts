import type { Pool, PoolClient } from "pg";

import { isQueryTimeoutError, queryWithTimeout } from "./client";

/** Bounds `ROLLBACK` on a dead connection so cleanup never stalls for another full pool timeout. */
const ROLLBACK_QUERY_TIMEOUT_MS = 5_000;

export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
  mode?: "read-only-snapshot",
): Promise<T> {
  const client = await pool.connect();
  let shouldReleaseClient = true;

  try {
    await client.query(mode === "read-only-snapshot" ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    if (isQueryTimeoutError(error)) {
      // pg leaves the timed-out query active on the client without closing the
      // socket; issuing ROLLBACK would queue behind it. Dropping the client
      // destroys the socket and lets Postgres roll back the transaction.
      client.release(true);
      shouldReleaseClient = false;
    } else {
      shouldReleaseClient = await rollbackTransaction(client);
    }
    throw error;
  } finally {
    if (shouldReleaseClient) {
      client.release();
    }
  }
}

async function rollbackTransaction(client: PoolClient): Promise<boolean> {
  try {
    await client.query(queryWithTimeout("ROLLBACK", ROLLBACK_QUERY_TIMEOUT_MS));
    return true;
  } catch {
    client.release(true);
    return false;
  }
}
