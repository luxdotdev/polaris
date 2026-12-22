import { once } from "node:events";
import { connect } from "node:net";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { startDaemon } from "../daemon.ts";

const home = process.argv[2];

if (home === undefined) throw new Error("expected a temporary Daemon home");

const daemon = await startDaemon({
  home,
  benchHarness: true,
  env: process.argv[3] === "override" ? { POLARIS_HANDOFF: process.env.POLARIS_HANDOFF ?? "" } : {},
});

try {
  // A Daemon that takes a hand-off records the upgrade as done before its socket opens.
  if (existsSync(join(home, "upgrade-status.json")))
    throw new Error("the Daemon took the upgrade hand-off");
  const socket = connect(daemon.socketPath);

  try {
    await once(socket, "connect");
  } finally {
    socket.destroy();
  }
} finally {
  await daemon.stop();
}
