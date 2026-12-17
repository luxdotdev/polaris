import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pinAssets, policy } from "./policy.ts";

const out = join(import.meta.dirname, "public");

const index = join(out, "index.html");

const html = readFileSync(index, "utf8");

const pinned = pinAssets(html, (path) => readFileSync(join(out, path)));

writeFileSync(index, pinned);

writeFileSync(
  join(import.meta.dirname, ".csp"),
  policy(pinned, process.env.WEB_APP_RELAY_ORIGIN ?? "wss://relay.polaris.lux.dev")
);
