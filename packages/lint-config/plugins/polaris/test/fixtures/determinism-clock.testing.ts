import { expect, setSystemTime } from "bun:test";
import * as fc from "fast-check";

fc.configureGlobal({ seed: 10 });
fc.assert(property);
setSystemTime(new Date(0));
const started = Date.now();
setSystemTime(new Date(5));
expect(Date.now() - started).toBeGreaterThanOrEqual(5);
