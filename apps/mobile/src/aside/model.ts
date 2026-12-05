/**
 * What the Aside sheet shows (CONTEXT.md: Aside; ADR 0125), as pure functions: `/btw` in the
 * thread composer, the open Aside and the cleared ones, who answered, and why an ask failed.
 */
import {
  ASIDE_SLASH_COMMAND,
  type Aside,
  type AsideEntry,
  asideBringInText,
  type HarnessKind,
  openAside,
} from "@polaris/protocol";
import { harnessName } from "../thread/labels.ts";
import { clockOf } from "../thread/rows.ts";
import type { AsideFailure } from "./source.ts";

const COMMAND = new RegExp(`^\\s*/${ASIDE_SLASH_COMMAND}(?:\\s+([\\s\\S]*))?$`);

/** The question after `/btw` in the composer's text ("" for `/btw` alone); null when it isn't one. */
export const asideCommand = (text: string): string | null => {
  const match = COMMAND.exec(text);

  return match === null ? null : (match[1] ?? "").trim();
};

export interface AsideView {
  /** The open Aside, if any. */
  readonly open: Aside | null;
  /** Cleared Asides, newest first. */
  readonly earlier: ReadonlyArray<Aside>;
  /** The open Aside's entry still answering. */
  readonly answering: AsideEntry | null;
}

export const asideView = (asides: ReadonlyArray<Aside>): AsideView => {
  const open = openAside(asides) ?? null;

  return {
    open,
    earlier: asides.filter((aside) => aside.clearedAt !== null).reverse(),
    answering: open?.entries.find((entry) => entry.status === "answering") ?? null,
  };
};

/**
 * The line over an answer: "Answer" from the session's own Harness, else who answered it
 * ("Answered by Codex · gpt-5"), as a Suggested Reply fallback does.
 */
export const answererLine = (entry: AsideEntry, sessionHarness: HarnessKind): string => {
  const { harness, model } = entry.answeredBy;

  if (harness === sessionHarness) return "Answer";

  return model === null
    ? `Answered by ${harnessName(harness)}`
    : `Answered by ${harnessName(harness)} · ${model}`;
};

/** Under an entry that ended without a whole answer; null for one answered or answering. */
export const endedLine = (entry: AsideEntry): string | null => {
  if (entry.status === "stopped") return "Stopped";

  if (entry.status === "failed")
    return entry.error === null || entry.error === "" ? "Couldn't answer" : entry.error;

  return null;
};

/** Bring into session is offered for an entry with an answer that is no longer arriving. */
export const canBringIn = (entry: AsideEntry): boolean =>
  entry.status !== "answering" && entry.answer.trim() !== "";

/** The composer's text after Bring into session: the entry after what's already typed. */
export const bringInto = (composer: string, entry: AsideEntry): string => {
  const brought = asideBringInText(entry);

  return composer.trim() === "" ? brought : `${composer.trimEnd()}\n\n${brought}`;
};

/** "Cleared 11:42" over an earlier Aside. */
export const clearedLine = (aside: Aside): string => {
  const clock = aside.clearedAt === null ? null : clockOf(new Date(aside.clearedAt));

  return clock === null ? "Cleared" : `Cleared ${clock}`;
};

/** Why the last ask, stop or clear failed, as the sheet says it. */
export const failureLine = (failure: AsideFailure, host: string): string => {
  if (failure.unsupported) return `The daemon on ${host} doesn't answer asides yet`;

  if (failure.refused === "no-transcript") return "Nothing to answer from yet: no turn has run";

  if (failure.refused === "no-runner") return "No harness on this host can answer an aside";

  if (failure.refused === "answering") return "Wait for the answer above, or stop it";

  return failure.message;
};

/** The sheet field's placeholder: why it can't take a question now, or what it asks. */
export const fieldPlaceholder = (state: {
  readonly away: boolean;
  readonly answering: boolean;
  readonly open: boolean;
}): string => {
  if (state.away) return "Waiting for the host";

  if (state.answering) return "Answering…";

  return state.open ? "Ask a follow-up" : "Ask about this session";
};
