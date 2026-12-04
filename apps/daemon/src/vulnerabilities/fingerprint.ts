/**
 * Fingerprints for dedupe: what a new record is matched against the Workspace's own. Line
 * numbers never count, so a flaw keeps its fingerprint when the code around it moves.
 */
import { type VulnerabilityDraft, VulnerabilityLocation } from "@polaris/protocol";

const VERSION = "v1";

const digest = (parts: ReadonlyArray<string>) =>
  new Bun.CryptoHasher("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 24);

const collapse = (text: string) => text.replaceAll(/\s+/g, " ").trim();

/** `./src//a.ts` and `src\a.ts` are `src/a.ts`. */
const normalPath = (path: string) =>
  path.trim().replaceAll("\\", "/").replaceAll(/\/+/g, "/").replace(/^\.\//, "");

/** Where a location is, without its lines: a path, or a Service and its route. */
export const locationKey = (location: VulnerabilityLocation): string =>
  VulnerabilityLocation.match(location, {
    Code: ({ path }) => `code:${normalPath(path)}`,
    Route: ({ service, route }) =>
      `route:${collapse(service).toLowerCase()} ${collapse(route ?? "").toLowerCase()}`,
  });

/** Words only, lowercased: "SQL injection in `search`" and "Sql Injection in search." agree. */
const titleKey = (title: string) =>
  title
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * The fingerprints of a draft: one from its weakness, first location and title, and, when
 * the recorder quotes the flagged code, one from that code with whitespace collapsed.
 */
export const fingerprintsOf = (
  draft: Pick<VulnerabilityDraft, "title" | "cwe" | "locations">,
  code: string | null
): ReadonlyArray<string> => {
  const where = locationKey(draft.locations[0]);
  const cwe = draft.cwe ?? "";
  const byTitle = `${VERSION}:t:${digest([cwe, where, titleKey(draft.title)])}`;
  const quoted = code === null ? "" : collapse(code);

  return quoted === "" ? [byTitle] : [byTitle, `${VERSION}:c:${digest([cwe, where, quoted])}`];
};
