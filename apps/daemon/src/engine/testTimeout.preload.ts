import { setDefaultTimeout } from "bun:test";

// The watchdog's default, so a plain `bun test` has it too.
setDefaultTimeout(60_000);
