// pnpm local:down — stop the validator and evidence API started by local:up and
// delete the ephemeral keys, env and demo state. Logs and the ledger are kept
// for debugging (the next local:up resets the ledger).
import { PATHS } from "./local/paths.js";
import { isAlive, isOurProcess, readPids, removeIfExists, stopGroup, type Pids } from "./local/runtime.js";

const pids = readPids();
let stopped = 0;
for (const [name, pid] of Object.entries(pids) as [keyof Pids, number | undefined][]) {
  if (pid === undefined) continue;
  if (!isAlive(pid)) {
    process.stdout.write(`==> ${name} (pid ${pid}) already stopped\n`);
    continue;
  }
  if (!isOurProcess(name, pid)) {
    // The pid was reused by another program (crash or reboot since local:up): never signal it.
    process.stdout.write(`==> ${name}: pid ${pid} is now a different process; not touching it\n`);
    continue;
  }
  await stopGroup(pid);
  stopped += 1;
  process.stdout.write(`==> stopped ${name} (pid ${pid})\n`);
}
for (const p of [PATHS.keys, PATHS.env, PATHS.state, PATHS.pids]) removeIfExists(p);
process.stdout.write(`${stopped ? "local stack down" : "nothing was running"}; removed ephemeral keys and env (logs kept in ${PATHS.logs})\n`);
