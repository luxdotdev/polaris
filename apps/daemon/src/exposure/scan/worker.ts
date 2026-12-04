/** The scan worker: reads one Service's code and extracts its routes and origin per message. */
import { Schema } from "effect";
import { loadAstGrep, type AstGrep } from "../../rules/patterns/native.ts";
import { extract, ExtractJob } from "./extract.ts";

declare const self: Worker;

let napi: AstGrep | undefined;

self.onmessage = async (event: MessageEvent<unknown>) => {
  try {
    const job = Schema.decodeUnknownSync(ExtractJob)(event.data);
    napi ??= await loadAstGrep();
    self.postMessage(await extract(napi, job));
  } catch {
    self.postMessage({ failed: true });
  }
};
