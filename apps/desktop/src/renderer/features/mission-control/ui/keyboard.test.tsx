/** Keyboard only, from the open card to the result (ENG-1365, ENG-1370). */
import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { reviewRoute } from "../../../routes/review.ts";
import { sessionKey } from "../../../store/store.ts";
import { pullList, pullRow } from "../../../test/github.testing.ts";
import { pullsStore } from "../../pulls/store.ts";
import { SESSION_FINDINGS } from "../../review/preview/fixtures.ts";
import { openReveals, reveals } from "../../review/model/reveal.ts";
import { subjectKey, surfaceStore, updateSurface } from "../../review/surface.ts";
import { turnRequests } from "../../session/revealTurn.ts";
import { mountMissionControl } from "./keyboard.testing.tsx";
import { edit, model, sessionModel, turn } from "./prompt/inside.testing.ts";

const s1 = SessionId.make("s1");

const pull = { repo: { owner: "acme", name: "atlas" }, number: 7, pullId: "PR_7" };

let uninstall = () => {};

const mount = () => {
  const turns = [turn(0, "Read the queue"), turn(1, "Add a backoff", [edit("e1", "src/retry.ts")])];

  const card = mountMissionControl({
    hostModels: { local: model },
    sessions: { [sessionKey("local", s1)]: sessionModel(turns) },
  });

  uninstall = card.uninstall;

  return card;
};

beforeEach(() => localStorage.clear());

afterEach(() => {
  uninstall();
  cleanup();
  reviewRoute.setState({ subject: null });
  pullsStore.setState({ list: null });
  surfaceStore.setState({}, true);
  turnRequests.setState({ pending: null });
});

/** The place the Review of `key` shows as it opens. */
const revealed = (key: string) => {
  const close = openReveals(key);
  const { request } = reveals.get(key).context;

  close();

  return request === null
    ? null
    : { path: request.path, line: request.line, turnId: request.turnId };
};

describe("Review's rows (ENG-1365)", () => {
  test("typing part of a pull request's title and ↵ opens it in Review", () => {
    pullsStore.setState({ list: pullList([pullRow()]) });
    const card = mount();

    card.type("one port");
    expect(card.focused()).toContain("Serve on one port");
    card.press("Enter");

    expect(card.isOpen()).toBe(false);
    expect(reviewRoute.getState().subject).toEqual({ kind: "pull", pull });
    expect(card.navigation.store.getState().mode).toBe("review");
  });

  test("the open Review's file and finding open at their place in its diff", () => {
    const subject = { kind: "pull", pull } as const;
    const key = subjectKey(subject);
    const [finding] = SESSION_FINDINGS;

    if (finding === undefined) throw new Error("no finding");
    reviewRoute.setState({ subject });
    updateSurface(key, {
      paths: ["src/ports.ts"],
      findings: [finding],
    });

    const card = mount();

    card.type("ports.ts");
    card.press("Enter");
    expect(revealed(key)).toMatchObject({ path: "src/ports.ts", line: 0 });

    act(() => card.navigation.actions.openJump());
    card.type("API key");
    card.press("Enter");
    expect(revealed(key)).toMatchObject({ path: finding.path, line: finding.lines.end });
    expect(surfaceStore.getState()[key]?.selectedFinding).toBe(finding.id);
  });
});

describe("Tab into a session or Workspace (ENG-1370)", () => {
  test("Tab on a session lists its Turns and files, and ↵ goes to the Turn", () => {
    const card = mount();

    card.type("retry webhooks");
    card.press("Tab");
    expect(card.headings()).toEqual(["Turns", "Changed files"]);
    expect(card.focused()).toContain("Add a backoff");

    card.press("ArrowDown");
    card.press("Enter");

    expect(card.isOpen()).toBe(false);
    expect(turnRequests.getState().pending).toEqual({
      hostKey: "local",
      sessionId: s1,
      turnId: turn(0, "").turn.id,
    });
  });

  test("a changed file opens in Review at the Turn that changed it", () => {
    const card = mount();

    card.type("retry webhooks");
    card.press("Tab");
    card.type("retry.ts");
    card.press("Enter");

    const subject = { kind: "session", hostKey: "local", sessionId: s1 } as const;

    expect(reviewRoute.getState().subject).toEqual({
      ...subject,
      turnId: turn(1, "").turn.id,
    });
    expect(revealed(subjectKey(subject))).toEqual({
      path: "src/retry.ts",
      line: 0,
      turnId: turn(1, "").turn.id,
    });
  });

  test("Workspace, then a session in it, then ⇧Tab twice back to the query, row focused", () => {
    const card = mount();

    // Its sessions carry the Workspace's name too, but not the word.
    card.type("atlas workspace");
    expect(card.focused()).toContain("workspace ·");
    card.press("Tab");
    expect(card.headings()).toEqual(["Sessions", "Worktrees"]);

    card.type("retry");
    card.press("Tab");
    expect(card.headings()).toEqual(["Turns", "Changed files"]);

    card.press("Tab", { shiftKey: true });
    expect(card.field().value).toBe("retry");
    expect(card.focused()).toContain("Retry webhooks");

    card.press("Tab", { shiftKey: true });
    expect(card.field().value).toBe("atlas workspace");
    expect(card.focused()).toContain("workspace ·");
  });

  test("a session's feed is open only while inside it", () => {
    const card = mount();

    card.type("retry webhooks");
    const before = card.feeds.length;

    card.press("Tab");
    expect(card.feeds.length).toBeGreaterThan(before);
    card.press("Escape");
    expect(card.isOpen()).toBe(true);
    card.press("Escape");
    expect(card.feeds).toEqual([]);
  });
});
