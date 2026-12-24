/**
 * Output's Aside tab (`#preview/aside-*`; ADR 0125): a Working session asked about mid-Turn,
 * in each state: empty, answering, answered (by a fallback Harness, with history), failed,
 * stopped, refused, and with the Host reconnecting.
 */
import {
  Aside,
  AsideAnswerer,
  AsideEntry,
  AsideEntryId,
  AsideId,
  type AsideEntryStatus,
  type SessionId,
  TurnItem,
  type WorkspaceId,
} from "@polaris/protocol";
import type { StoreApi } from "zustand/vanilla";
import type { SessionModel } from "../../../store/sessionModel.ts";
import type { AppState } from "../../../store/store.ts";
import { refusalText } from "../aside/model.ts";
import { patchAsideUi } from "../aside/state.ts";
import { showOutput } from "../output/actions.ts";
import { pickTab } from "../output/front/index.ts";
import { uiKey } from "../state.ts";
import { ago, model, session, turn, view } from "./fixtures.ts";

export const ASIDE_SCENES = [
  "aside-empty",
  "aside-answering",
  "aside-answered",
  "aside-failed",
  "aside-stopped",
  "aside-refused",
  "aside-away",
] as const;

export type AsideScene = (typeof ASIDE_SCENES)[number];

const I = TurnItem.cases;

const own = AsideAnswerer.make({ harness: "claude", model: null });

const ANSWER = `The retry fires because \`reconnect()\` treats a closed socket as transient.

- It backs off 250 ms, then 1 s, then 4 s.
- After the third try it gives up and marks the host **offline**.

So the flaky test is racing the second backoff, not the socket itself.`;

const entry = (
  id: string,
  question: string,
  answer: string,
  status: AsideEntryStatus,
  extra: Partial<Pick<AsideEntry, "answeredBy" | "error">> = {}
) =>
  AsideEntry.make({
    id: AsideEntryId.make(id),
    question,
    answer,
    answeredBy: extra.answeredBy ?? own,
    status,
    error: extra.error ?? null,
    askedAt: ago(120),
    endedAt: status === "answering" ? null : ago(90),
  });

const aside = (
  sessionId: SessionId,
  id: string,
  entries: ReadonlyArray<AsideEntry>,
  cleared = false
) =>
  Aside.make({
    id: AsideId.make(id),
    sessionId,
    openedAt: ago(600),
    clearedAt: cleared ? ago(300) : null,
    entries,
  });

const WHY = "Why does the reconnect test retry three times?";

const entriesFor = (scene: AsideScene): ReadonlyArray<AsideEntry> => {
  const first = entry("e1", WHY, ANSWER, "answered");

  switch (scene) {
    case "aside-empty":
    case "aside-refused":
      return [];
    case "aside-answering":
      return [
        first,
        entry(
          "e2",
          "Would a fake clock fix it?",
          "Yes: the backoff reads `Clock`, so",
          "answering"
        ),
      ];
    case "aside-answered":
      return [
        entry("e1", WHY, ANSWER, "answered", {
          answeredBy: AsideAnswerer.make({ harness: "codex", model: "gpt-5.4-mini" }),
        }),
      ];
    case "aside-failed":
      return [
        first,
        entry("e2", "Which commit added the backoff?", "It looks like", "failed", {
          error: "timed out after 2 minutes",
        }),
      ];
    case "aside-stopped":
      return [
        first,
        entry(
          "e2",
          "Walk me through every caller of reconnect()",
          "There are four callers. The first is",
          "stopped"
        ),
      ];
    case "aside-away":
      return [first];
  }
};

export const asideModel = (scene: AsideScene) => (): SessionModel => {
  const s = session(`s-${scene}`, {
    title: "Fix the flaky reconnect test",
    harness: "claude",
    state: "working",
    model: "claude-opus-5",
    turnCount: 3,
  });

  const history =
    scene === "aside-answered"
      ? [
          aside(
            s.id,
            "a0",
            [entry("old", "What does the test harness mock?", "Only the socket.", "answered")],
            true
          ),
        ]
      : [];

  const entries = entriesFor(scene);

  return model({
    session: s,
    turns: [
      view(turn(s.id, 2, "Find out why the reconnect test is flaky and fix it", "working"), [
        I.AssistantMessage.make({
          id: "m1",
          text: "Running the reconnect tests 50 times to catch the flake.",
        }),
      ]),
    ],
    asides: entries.length === 0 ? history : [...history, aside(s.id, "a1", entries)],
  });
};

const isAsideScene = (scene: string): scene is AsideScene =>
  ASIDE_SCENES.some((name) => name === scene);

/** Opens Output on the Aside tab; the refused scene adds its reason, the away one its Host. */
const showAsideScene = (
  scene: AsideScene,
  place: { readonly hostKey: string; readonly workspaceId: WorkspaceId },
  sessionId: SessionId,
  store: StoreApi<AppState>
) => {
  const key = uiKey(place.hostKey, sessionId);

  showOutput(place, sessionId);
  pickTab(place.hostKey, sessionId, "aside");

  if (scene === "aside-refused")
    patchAsideUi(key, {
      draft: "Why does the reconnect test retry three times?",
      refusal: refusalText({ code: "AsideRefused", message: "no-transcript" }, "Vega Studio"),
    });

  if (scene === "aside-away")
    store.setState((s) => ({
      hosts: s.hosts.map((h) => ({ ...h, status: { ...h.status, state: "reconnecting" } })),
    }));
};

type Place = Parameters<typeof showAsideScene>[1];

/** For an Aside scene: its session added to the store (`withSession`), shown on the Aside tab. */
export const prepareAsideScene = (
  scene: string,
  place: Place,
  store: StoreApi<AppState>,
  withSession: (model: SessionModel) => AppState
): SessionModel | null => {
  if (!isAsideScene(scene)) return null;
  const shown = asideModel(scene)();

  store.setState(withSession(shown));

  if (shown.session !== null) showAsideScene(scene, place, shown.session.id, store);

  return shown;
};
