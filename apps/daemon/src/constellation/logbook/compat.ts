import { type Capability, type LogbookEntry, LogbookPage } from "@polaris/protocol";
import { Struct } from "effect";

/** A Client that can't decode `navigator` reads the entry as the Lead's: an agent's, never the user's. */
const withoutNavigator = (entry: LogbookEntry): LogbookEntry =>
  entry.author === "navigator" ? { ...entry, author: "lead" } : entry;

export const forClient =
  (capabilities: ReadonlyArray<Capability>) =>
  (page: LogbookPage): LogbookPage =>
    capabilities.includes("constellation.logbook-navigator")
      ? page
      : new LogbookPage({
          ...Struct.omit(page, ["entries"]),
          entries: page.entries.map(withoutNavigator),
        });
