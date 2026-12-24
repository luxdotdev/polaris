/** The Constellation names and Loop titles of a book listing, as an agent may read them (ENG-1779). */
import { type BookOrigin, LoopBookSummary, VulnerabilityBookSummary } from "@polaris/protocol";
import { Struct } from "effect";
import { constellationName, sourcedText, type WorkerText } from "../constellation/statusPrivacy.ts";
import type { ReadModel } from "../store/model.ts";
import type { FullBookListing } from "./bookMetadata.ts";

/** Each name its author's session keeps from `allow` reads as the Constellation's id. */
export const projectBookNames = (
  model: ReadModel,
  listing: FullBookListing,
  allow: WorkerText | undefined
): FullBookListing => {
  if (allow === undefined) return listing;

  const nameOf = ({ constellationId, constellation }: Omit<BookOrigin, "taskId">) => {
    const record = model.constellations.get(constellationId);

    return record === undefined ? constellation : constellationName(record, allow);
  };

  return {
    books: listing.books.map((book) =>
      book.origin === null
        ? book
        : new VulnerabilityBookSummary({
            ...Struct.omit(book, ["origin"]),
            origin: { ...book.origin, constellation: nameOf(book.origin) },
          })
    ),
    loops: listing.loops.map((loop) => {
      const sources = model.constellations.get(loop.constellationId)?.taskSources.get(loop.taskId);

      return new LoopBookSummary({
        ...Struct.omit(loop, ["constellation", "title"]),
        constellation: nameOf(loop),
        // A Loop whose Task has no title is listed by its id, which no one wrote.
        title:
          loop.title === String(loop.taskId)
            ? loop.title
            : sourcedText(allow, sources?.get(loop.title), loop.title),
      });
    }),
  };
};
