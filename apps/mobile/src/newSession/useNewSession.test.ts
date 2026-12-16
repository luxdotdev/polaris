/** A mounted new session (`mounted.testing.ts`): each test drives the screen's own callbacks. */
import { describe, expect, test } from "bun:test";
import type { HostHarnesses } from "@polaris/protocol";
import { rememberModels } from "../composer/modelNames.ts";
import type { NewSessionApi } from "./api.ts";
import {
  Blocker,
  captions,
  claudeOnly,
  fakeApi,
  holding,
  host,
  modelRows,
  open,
  OPUS,
  ran,
  READY,
  report,
  startedWith,
  typeAndSend,
  visible,
  wordsIn,
} from "./mounted.testing.ts";
import type { SheetHost } from "./model.ts";

const MODEL_NAMES = [OPUS.name, "Sonnet 5.5"];

/** The names of the Model rows the open sheet shows checked. */
const checked = (screen: ReturnType<typeof open>) =>
  modelRows(screen, MODEL_NAMES)
    .filter((row) => row.props.on === true)
    .map((row) => row.props.title);

const tapModel = (screen: ReturnType<typeof open>, name: string) => {
  screen.current().sheet?.setOpen(true);
  modelRows(screen, [name])[0]?.props.onPress?.();
};

describe("a new session, mounted", () => {
  test("an unselected card shows its own pick, and tapping it starts on exactly that", async () => {
    const fake = fakeApi({ availability: async () => READY });
    const screen = open({ hosts: () => [host("round-trip")], api: () => fake.api });

    await screen.settle();
    // Claude Code opens on Sonnet, the last-used Model; pick Opus, then switch to Codex.
    tapModel(screen, "Opus 5.5");
    screen.current().session.choice.setHarness("codex");
    await screen.settle();

    expect(captions(screen.current().session).get("claude")).toBe("Opus 5.5");

    screen.current().session.choice.setHarness("claude");
    await typeAndSend(screen);

    expect(startedWith(fake.started[0])).toMatchObject({ harness: "claude", model: "opus" });
  });

  test("Check again and a reconnect keep a listed Harness that can't start, and Send stays off", async () => {
    let connected = true;
    const fake = fakeApi({ availability: async () => READY });
    const screen = open({ hosts: () => [{ ...host("keeps"), connected }], api: () => fake.api });

    await screen.settle();
    screen.current().session.choice.setHarness("opencode");
    screen.current().session.draft.setText("Fix the relay");
    await screen.settle();
    screen.current().session.choice.refresh();
    await screen.settle();
    connected = false;
    screen.rerender();
    connected = true;
    screen.rerender();
    await screen.settle();
    await screen.current().session.send();

    const { session } = screen.current();

    expect(fake.checks).toEqual(["keeps", "keeps fresh", "keeps"]);
    expect([session.choice.harness, session.blocker?.kind, session.why]).toEqual([
      "opencode",
      "setup",
      "OpenCode can't start yet",
    ]);
    expect(fake.started).toEqual([]);
  });

  test("while the last-used Model is being listed, the card and chip say so, then name it", async () => {
    const models = holding();

    const fake = fakeApi({
      availability: async () => READY,
      models: (_, harness) => models.hold(() => claudeOnly(harness)),
    });

    const screen = open({ hosts: () => [host("pending")], api: () => fake.api });

    await screen.settle();

    expect([
      captions(screen.current().session).get("claude"),
      screen.current().sheet?.label,
    ]).toEqual(["Checking models…", "Checking models…"]);

    models.release();
    await screen.settle();

    expect([
      captions(screen.current().session).get("claude"),
      screen.current().sheet?.label,
    ]).toEqual(["Sonnet 5.5", "Sonnet 5.5"]);
  });

  test("picking another Host asks for its Models only from its own report", async () => {
    const late = holding();

    const fake = fakeApi({
      availability: (hostId) =>
        hostId === "host-a"
          ? Promise.resolve(READY)
          : late.hold(() =>
              report({ claude: "not-installed", codex: "not-installed", opencode: "ready" })
            ),
    });

    const screen = open({ hosts: () => [host("host-a"), host("host-b")], api: () => fake.api });

    await screen.settle();
    screen.current().session.pick({ hostId: "host-b", workspaceId: "host-b-w" });
    await screen.settle();

    const waiting = screen.current().session;

    expect([waiting.choice.load.kind, waiting.choice.harness, waiting.cards]).toEqual([
      "loading",
      null,
      [],
    ]);

    late.release();
    await screen.settle();

    expect(fake.asked.filter((a) => a.startsWith("host-b/"))).toEqual(["host-b/opencode"]);
    expect(screen.current().session.choice.harness).toBe("opencode");
  });

  test.each([true, false])(
    "a failed check offers Check again (keyboard up: %p), which checks and recovers",
    async (typing) => {
      let answer: () => Promise<HostHarnesses> = async () => {
        throw new Error("timed out");
      };

      const fake = fakeApi({ availability: () => answer() });
      const screen = open({ hosts: () => [host("failing")], api: () => fake.api });

      await screen.settle();
      screen.current().session.draft.setText("Fix the relay");
      await screen.settle();

      const { session } = screen.current();

      expect(session.blocker).toEqual({
        kind: "failed",
        line: "Couldn't check harnesses: timed out",
      });

      const shown = Blocker({
        blocker: session.blocker,
        typing,
        onCheckAgain: session.choice.refresh,
        onPlace: () => undefined,
      });

      const checkAgain = visible(shown).find((e) => e.props.testID === "blocker-check-again");

      answer = async () => READY;
      checkAgain?.props.onPress?.();
      await screen.settle();

      expect(fake.checks).toEqual(["failing", "failing fresh"]);
      expect([screen.current().session.choice.harness, screen.current().session.why]).toEqual([
        "claude",
        null,
      ]);
    }
  );

  test("the permission chip opens its sheet, and the mode tapped there is the mode StartSession carries", async () => {
    const fake = fakeApi({ availability: async () => READY });
    const screen = open({ hosts: () => [host("chip")], api: () => fake.api });

    await screen.settle();

    const shown = (title: string) =>
      visible(screen.current().chip).find((e) => e.props.title === title);

    expect(shown("Full access")).toBeUndefined();

    visible(screen.current().chip)
      .find((e) => e.props.testID === "permission-mode")
      ?.props.onPress?.();

    const fullAccess = shown("Full access");

    expect(fullAccess).toBeDefined();
    fullAccess?.props.onPress?.();
    expect(shown("Full access")).toBeUndefined();
    await typeAndSend(screen);

    expect(startedWith(fake.started[0])).toMatchObject({ permissionMode: "full-access" });
  });
});

describe("the selection holds through reconnects and late answers (RVF4b)", () => {
  test("a Model picked on the default Harness keeps that Harness through a newer session elsewhere and a reconnect", async () => {
    const fake = fakeApi({ availability: async () => READY });
    let on: SheetHost = host("pinned");
    const screen = open({ hosts: () => [on], api: () => fake.api });

    await screen.settle();
    tapModel(screen, "Opus 5.5");
    on = {
      ...on,
      sessions: [...on.sessions, ran("pinned", "codex", null, "2026-12-15T10:00:00Z")],
    };
    screen.rerender();
    on = { ...on, connected: false };
    screen.rerender();
    on = { ...on, connected: true };
    screen.rerender();
    await typeAndSend(screen);

    expect(startedWith(fake.started[0])).toMatchObject({ harness: "claude", model: "opus" });
  });

  test("while Models are being listed, the sheet checks none, and a cached row tapped is the Model sent", async () => {
    const models = holding();

    const fake = fakeApi({
      availability: async () => READY,
      models: (_, harness) => models.hold(() => claudeOnly(harness)),
    });

    // Another screen listed only Opus here; this Host's last session ran Sonnet.
    rememberModels("cached", "claude", [OPUS]);
    const screen = open({ hosts: () => [host("cached")], api: () => fake.api });

    await screen.settle();
    screen.current().sheet?.setOpen(true);

    expect([screen.current().sheet?.label, checked(screen)]).toEqual(["Checking models…", []]);

    tapModel(screen, "Opus 5.5");

    expect([screen.current().sheet?.label, checked(screen)]).toEqual(["Opus 5.5", ["Opus 5.5"]]);

    models.release();
    await typeAndSend(screen);

    expect(startedWith(fake.started[0])).toMatchObject({ harness: "claude", model: "opus" });
  });

  test("the sheet says Models are being checked until the Harness answers that it lists none", async () => {
    const models = holding();

    const fake = fakeApi({
      availability: async () => report({ codex: "ready" }),
      models: (_, harness) => models.hold(() => claudeOnly(harness)),
    });

    const screen = open({ hosts: () => [{ ...host("cold"), sessions: [] }], api: () => fake.api });

    await screen.settle();
    screen.current().sheet?.setOpen(true);

    const waiting = wordsIn(screen.current().modelSheet);

    expect(waiting).toContain("Checking models…");
    expect(waiting).not.toContain("doesn't list its models");

    models.release();
    await screen.settle();

    expect(wordsIn(screen.current().modelSheet)).toContain(
      "Default · this harness doesn't list its models"
    );
  });

  test("a Host that connects after the screen opened lists its Models over the current API", async () => {
    const gone = (): never => {
      throw new Error("No connection to late");
    };

    const first: NewSessionApi = { availability: gone, models: gone, dispatch: gone };
    const fake = fakeApi({ availability: async () => READY });
    let hosts: ReadonlyArray<SheetHost> = [];
    let api = first;
    const screen = open({ hosts: () => hosts, api: () => api });

    await screen.settle();
    hosts = [host("late")];
    api = fake.api;
    screen.rerender();
    await typeAndSend(screen);

    expect(fake.asked).toContain("late/claude");
    expect(startedWith(fake.started[0])).toMatchObject({ harness: "claude", model: "sonnet" });
  });

  test("a Models call that throws leaves the Harness on its default, and Send on", async () => {
    const fake = fakeApi({
      availability: async () => READY,
      models: () => {
        throw new Error("No connection to throws");
      },
    });

    const screen = open({ hosts: () => [host("throws")], api: () => fake.api });

    await typeAndSend(screen);

    expect(screen.current().sheet?.label).toBe("Default");
    expect(startedWith(fake.started[0])).toMatchObject({ harness: "claude", model: null });
  });

  test("Check again probes afresh once: a reconnect and another Host read the Daemon's cache", async () => {
    let answer: () => Promise<HostHarnesses> = async () => {
      throw new Error("timed out");
    };

    const fake = fakeApi({ availability: () => answer() });
    let a = host("retry-a");
    const screen = open({ hosts: () => [a, host("retry-b")], api: () => fake.api });

    await screen.settle();
    answer = async () => READY;
    screen.current().session.choice.refresh();
    await screen.settle();
    a = { ...a, connected: false };
    screen.rerender();
    a = { ...a, connected: true };
    screen.rerender();
    await screen.settle();
    screen.current().session.pick({ hostId: "retry-b", workspaceId: "retry-b-w" });
    await screen.settle();

    expect(fake.checks).toEqual(["retry-a", "retry-a fresh", "retry-a", "retry-b"]);
  });
});
