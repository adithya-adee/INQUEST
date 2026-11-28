// pnpm local:down — stop the validator and evidence API started by local:up and
// delete the ephemeral keys, env and demo state. Logs and the ledger are kept
// for debugging (the next local:up resets the ledger).
import { PATHS } from "./local/paths.js";
import { isAlive, readPids, removeIfExists, stopGroup } from "./local/runtime.js";

const pids = readPids();
let stopped = 0;
for (const [name, pid] of Object.entries(pids)) {
  if (pid === undefined) continue;
  if (!isAlive(pid)) {
    process.stdout.write(`==> ${name} (pid ${pid}) already stopped\n`);
    continue;
  }
  await stopGroup(pid);
  stopped += 1;
  process.stdout.write(`==> stopped ${name} (pid ${pid})\n`);
}
for (const p of [PATHS.keys, PATHS.env, PATHS.state, PATHS.pids]) removeIfExists(p);
process.stdout.write(`${stopped ? "local stack down" : "nothing was running"}; removed ephemeral keys and env (logs kept in ${PATHS.logs})\n`);
