/**
 * The Aside tab's reading of a session's Asides (ADR 0125): the open one, cleared ones for
 * history, the entry still answering, who answered, and what a refusal says.
 */
import { isKnownHarness } from "@polaris/protocol";
import { harnessHue } from "@polaris/ui";
import { Match } from "effect";
import type { SessionAside } from "../../../store/sessionAsides.ts";

export type AsideEntryView = SessionAside["entries"][number];

export interface AsideView {
  readonly open: SessionAside | null;
  /** Cleared Asides with at least one question, newest first. */
  readonly history: ReadonlyArray<SessionAside>;
  /** The open Aside's entry still answering, if any. */
  readonly answering: AsideEntryView | null;
}

export const asideView = (asides: ReadonlyArray<SessionAside>): AsideView => {
  const open = asides.find((a) => a.clearedAt === null) ?? null;
  const last = open?.entries.at(-1) ?? null;

  return {
    open,
    history: asides.filter((a) => a.clearedAt !== null && a.entries.length > 0).toReversed(),
    answering: last !== null && last.status === "answering" ? last : null,
  };
};

export const harnessName = (harness: string) =>
  isKnownHarness(harness) ? harnessHue(harness).name : harness;

/** "Answered by Codex · gpt-5": said only when the session's own Harness didn't answer. */
export const answererNote = (entry: AsideEntryView, sessionHarness: string): string | null => {
  const { harness, model } = entry.answeredBy;

  if (harness === sessionHarness) return null;
  const by = entry.status === "answering" ? "Answering with" : "Answered by";

  return model === null
    ? `${by} ${harnessName(harness)}`
    : `${by} ${harnessName(harness)} · ${model}`;
};

/** A cleared Aside's line in history: its first question. */
export const historyTitle = (aside: SessionAside): string =>
  aside.entries[0]?.question.trim().split("\n")[0] ?? "";

/** What the tab says when `aside.ask` (or stop, clear) didn't go through. */
export const refusalText = (
  error: { readonly code: string; readonly message: string },
  hostLabel: string
): string =>
  Match.value(error.code).pipe(
    Match.when("AsideRefused", () => refusedText(error.message)),
    Match.when("Unsupported", () => `The daemon on ${hostLabel} can't answer asides · update it`),
    Match.when("NotFound", () => `This session isn't on ${hostLabel} anymore`),
    Match.orElse(() => error.message)
  );

const refusedText = (reason: string) =>
  Match.value(reason).pipe(
    Match.when("no-transcript", () => "Nothing to answer from yet · send a turn first"),
    Match.when("no-runner", () => "No harness on this host can answer an aside"),
    Match.when("answering", () => "Still answering · stop it to ask again"),
    Match.orElse(() => reason)
  );

/** Why the tab can't ask, stop or clear right now: the Host is out of reach. */
export const awayText = (state: string, hostLabel: string): string | null =>
  Match.value(state).pipe(
    Match.when("connected", () => null),
    Match.when("reconnecting", () => `Reconnecting to ${hostLabel}`),
    Match.orElse(() => `${hostLabel} is offline`)
  );
