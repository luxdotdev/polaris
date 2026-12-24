/**
 * Who added a record's locations, fingerprints and suggested fix (V-523, ADR 0146): these carry no
 * author of their own, so the fold tallies their bytes for the session that wrote them.
 */
import type { AddedBytes, SessionId, Vulnerability } from "@polaris/protocol";

type Matched = Pick<Vulnerability, "locations" | "fingerprints">;

/** UTF-8 JSON bytes of `value`, with the comma beside it. */
export const textBytes = (value: Matched["locations"][number] | string) =>
  Buffer.byteLength(JSON.stringify(value)) + 1;

const gained = (before: Matched, after: Matched) =>
  [
    ...after.locations.slice(before.locations.length),
    ...after.fingerprints.slice(before.fingerprints.length),
  ].reduce((bytes, value) => bytes + textBytes(value), 0);

const tallied = (
  held: ReadonlyArray<AddedBytes>,
  sessionId: SessionId | null | undefined,
  bytes: number
): ReadonlyArray<AddedBytes> => {
  if (sessionId == null || bytes === 0) return held;
  const before = held.find((one) => one.sessionId === sessionId);

  return before === undefined
    ? [...held, { sessionId, bytes }]
    : held.map((one) => (one === before ? { sessionId, bytes: one.bytes + bytes } : one));
};

const field = (addedBytes: ReadonlyArray<AddedBytes>) =>
  addedBytes.length === 0 ? {} : { addedBytes };

/** `v`'s tally once `by` appended to its locations and fingerprints, leaving `after`. */
export const addedByFind = (v: Vulnerability, after: Matched, by: SessionId | null | undefined) =>
  field(tallied(v.addedBytes ?? [], by, gained(v, after)));

/**
 * `into`'s tally once it took what `from` holds, leaving `after`: what `from`'s own tally names
 * stays with those sessions, up to what `into` gained, and the rest is `from`'s finder's.
 */
export const addedByMerge = (
  into: Vulnerability,
  from: Vulnerability,
  after: Matched,
  finder: SessionId | null | undefined
) => {
  let left = gained(into, after);
  let tally = into.addedBytes ?? [];

  for (const { sessionId, bytes } of from.addedBytes ?? []) {
    const taken = Math.min(bytes, left);
    tally = tallied(tally, sessionId, taken);
    left -= taken;
  }

  return field(tallied(tally, finder, left));
};

/** The suggested fix a merge leaves, with who wrote it when `into` takes `from`'s. */
export const mergedSuggestion = (
  into: Vulnerability,
  from: Vulnerability,
  finder: SessionId | null | undefined
) => {
  if (into.suggestedFix !== null || from.suggestedFix === null) return {};
  const by = from.suggestedFixBy ?? finder;

  return {
    suggestedFix: from.suggestedFix,
    ...(by == null ? undefined : { suggestedFixBy: by }),
  };
};
