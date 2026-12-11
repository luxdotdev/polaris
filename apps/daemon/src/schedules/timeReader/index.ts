/** The live time reader: words → a checked rule and its reading (ADR 0145). */
export type { TimeBackend } from "./backend.ts";

export {
  READ_TIMEOUT,
  readRule,
  scheduleTimeReaderLive,
  type TimeReaderOptions,
} from "./service.ts";

export { readWords } from "./words.ts";
