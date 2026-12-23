/** The bundle entry for the shim test: the relay checks, then how often the native side ran. */
import { nativeCalls, padsLeft } from "./nativeOnBun.testing.ts";
import { runVectorChecks } from "./noiseCheck.ts";

const results = await runVectorChecks();

console.log(JSON.stringify({ results, nativeCalls: nativeCalls(), padsLeft: padsLeft() }));
