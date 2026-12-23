// A SQLite file locked by another connection, held on a thread of its own: node:sqlite blocks the
// thread that writes until the lock is free.
import { once } from "node:events";
import { Worker } from "node:worker_threads";

// The holder waits for locks too: outside WAL mode its COMMIT fails at once if it lands while a
// retry of the write holds the shared lock.
const HOLDER = `
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const { path, sql, writing } = workerData;
const db = new DatabaseSync(path, { timeout: 5000 });
db.exec("BEGIN IMMEDIATE");
db.exec(sql);
parentPort.postMessage("locked");
Atomics.wait(writing, 0, 0);
Atomics.wait(writing, 0, 1, 50);
db.exec("COMMIT");
db.close();
`;

/**
 * Runs `write` while another connection holds the write lock of the file at `path`, having run
 * `sql`; it commits 50 ms into the write. Returns how many milliseconds the write took.
 */
export async function writeWhileLocked(
  path: string,
  sql: string,
  write: () => void,
): Promise<number> {
  const writing = new Int32Array(new SharedArrayBuffer(4));
  const holder = new Worker(HOLDER, { eval: true, workerData: { path, sql, writing } });
  const exited = once(holder, "exit");
  await once(holder, "message");
  const started = performance.now();
  Atomics.store(writing, 0, 1);
  Atomics.notify(writing, 0);
  write();
  const took = performance.now() - started;
  await exited;
  return took;
}
