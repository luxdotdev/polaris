import { setDefaultTimeout } from "bun:test";

// Leave room for the shared Engine wait's named 10 s hang guard to report first.
setDefaultTimeout(20_000);
