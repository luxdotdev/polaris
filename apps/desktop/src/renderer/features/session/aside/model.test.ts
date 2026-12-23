import { describe, expect, test } from "bun:test";
import {
  Aside,
  AsideAnswerer,
  AsideEntry,
  AsideEntryId,
  AsideId,
  SessionId,
} from "@polaris/protocol";
import type { SessionAside } from "../../../store/sessionAsides.ts";
import { answererNote, type AsideEntryView, asideView, awayText, refusalText } from "./model.ts";

const at = "2026-12-05T10:00:00.000Z";

const entry = (id: string, extra: Partial<AsideEntryView> = {}) =>
  AsideEntry.make({
    id: AsideEntryId.make(id),
    question: `question ${id}`,
    answer: "",
    answeredBy: AsideAnswerer.make({ harness: "claude-code", model: null }),
    status: "answered",
    error: null,
    askedAt: at,
    endedAt: at,
    ...extra,
  });

const aside = (id: string, cleared: boolean, entries: ReadonlyArray<AsideEntry>): SessionAside =>
  Aside.make({
    id: AsideId.make(id),
    sessionId: SessionId.make("s1"),
    openedAt: at,
    clearedAt: cleared ? at : null,
    entries,
  });

describe("the Aside tab's view", () => {
  test("the open Aside shows; cleared ones with questions are history, newest first", () => {
    const view = asideView([
      aside("a1", true, [entry("e1")]),
      aside("a2", true, []),
      aside("a3", true, [entry("e2")]),
      aside("a4", false, [entry("e3"), entry("e4", { status: "answering" })]),
    ]);

    expect([
      String(view.open?.id),
      view.history.map((a) => String(a.id)),
      String(view.answering?.id),
    ]).toEqual(["a4", ["a3", "a1"], "e4"]);
  });

  test("an earlier entry still answering doesn't block: only the last can", () => {
    const view = asideView([
      aside("a1", false, [entry("e1", { status: "answering" }), entry("e2")]),
    ]);

    expect(view.answering).toBeNull();
  });

  test("who answered is said only when it isn't the session's own harness", () => {
    expect(answererNote(entry("e1"), "claude-code")).toBeNull();
    expect(
      answererNote(
        entry("e1", {
          answeredBy: AsideAnswerer.make({ harness: "codex", model: "gpt-5.4-mini" }),
        }),
        "opencode"
      )
    ).toBe("Answered by Codex · gpt-5.4-mini");
    expect(
      answererNote(
        entry("e1", {
          status: "answering",
          answeredBy: AsideAnswerer.make({ harness: "codex", model: null }),
        }),
        "cursor"
      )
    ).toBe("Answering with Codex");
  });
});

describe("what a refused ask says", () => {
  test.each([
    ["AsideRefused", "no-transcript", "Nothing to answer from yet · send a turn first"],
    ["AsideRefused", "no-runner", "No harness on this host can answer an aside"],
    ["AsideRefused", "answering", "Still answering · stop it to ask again"],
    ["Unsupported", "session.asides", "Polaris on Vega Studio can't answer asides · upgrade it"],
    ["NotFound", "gone", "This session isn't on Vega Studio anymore"],
    ["Disconnected", "Not connected to Vega Studio", "Not connected to Vega Studio"],
  ])("%s %s", (code, message, said) => {
    expect(refusalText({ code, message }, "Vega Studio")).toBe(said);
  });

  test("a host out of reach says so; a connected one says nothing", () => {
    expect(["connected", "reconnecting", "offline"].map((s) => awayText(s, "Pi 4"))).toEqual([
      null,
      "Reconnecting to Pi 4",
      "Pi 4 is offline",
    ]);
  });
});
