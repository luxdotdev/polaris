/** A mounted new session (`mounted.testing.ts`): each test drives the screen's own callbacks. */
import { describe, expect, test } from "bun:test";
import type { HarnessModels, HostHarnesses } from "@polaris/protocol";
import { modelsFor, rememberModels } from "../composer/modelNames.ts";
import type { NewSessionApi } from "./api.ts";
import {
  Blocker,
  captions,
  claudeOnly,
  effortPills,
  fakeApi,
  holding,
  host,
  listed,
  model,
  modelRows,
  open,
  OPUS,
  permissionChip,
  ran,
  READY,
  report,
  SONNET,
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

    const first: NewSessionApi = {
      availability: gone,
      models: gone,
      dispatch: gone,
      followTurns: gone,
      saveDraft: gone,
    };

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

    await screen.settle();
    expect(screen.current().sheet?.label).toBe("Default");
    await typeAndSend(screen);
    expect(screen.current().sheet).toBeNull();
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

describe("the Host must confirm a default before New session offers it (RVF4d)", () => {
  test("an empty reply leaves a cached Model tappable, not checked or sent by default", async () => {
    const previous = model("previous", "Previous", true, ["high"], "high");
    rememberModels("empty-list", "codex", [previous]);

    const fake = fakeApi({
      availability: async () => report({ codex: "ready" }),
      refuseStart: true,
    });

    const screen = open({
      hosts: () => [{ ...host("empty-list"), sessions: [] }],
      api: () => fake.api,
    });

    await screen.settle();
    screen.current().sheet?.setOpen(true);
    const { session, sheet } = screen.current();
    const [row] = modelRows(screen, [previous.name]);

    expect([
      session.choice.chosen?.status,
      captions(session).get("codex"),
      sheet?.label,
      row?.props.on,
      effortPills(screen),
    ]).toEqual(["unlisted", "Default", "Default", false, []]);
    await typeAndSend(screen);
    expect(startedWith(fake.started[0])).toMatchObject({ model: null, effort: null });

    tapModel(screen, previous.name);
    await screen.current().session.send();
    expect(startedWith(fake.started[1])).toMatchObject({ model: "previous", effort: null });
  });

  test.each([
    model("openai/gpt-5.5", "GPT 5.5", true, ["low", "high"]),
    model("inconsistent", "Inconsistent", true, ["low", "medium"], "high"),
  ])(
    "a listed default with unknown or unsupported effort leaves every pill tappable: $name",
    async (listedModel) => {
      const fake = fakeApi({
        availability: async () => report({ opencode: "ready" }),
        models: async (_, harness) => listed(harness, [listedModel]),
        refuseStart: true,
      });

      const screen = open({
        hosts: () => [{ ...host(listedModel.name), sessions: [] }],
        api: () => fake.api,
      });

      await screen.settle();
      screen.current().sheet?.setOpen(true);

      const pills = effortPills(screen);
      const [row] = modelRows(screen, [listedModel.name]);
      await typeAndSend(screen);

      tapModel(screen, listedModel.name);
      await screen.current().session.send();
      expect({
        label: screen.current().modelChip?.label,
        checked: row?.props.on,
        available: pills
          .filter((pill) => !pill.selected && pill.press !== undefined)
          .map((pill) => pill.effort),
        sent: fake.started.map(startedWith),
      }).toMatchObject({
        label: listedModel.name,
        checked: true,
        available: listedModel.efforts,
        sent: [
          { model: listedModel.id, effort: null },
          { model: listedModel.id, effort: null },
        ],
      });
      effortPills(screen)
        .find((pill) => pill.effort === "low")
        ?.press?.();
      await screen.current().session.send();
      expect(startedWith(fake.started[2])).toMatchObject({ model: listedModel.id, effort: "low" });
    }
  );
});

describe("what is shown is what Send dispatches (RVF4c)", () => {
  const rowsChecked = (screen: ReturnType<typeof open>, names: ReadonlyArray<string>) =>
    modelRows(screen, names)
      .filter((row) => row.props.on === true)
      .map((row) => row.props.title);

  test("while a Host with no session behind it lists its Models, the chip reads Default and no earlier default is checked", async () => {
    const previous = model("previous", "Previous", true);
    const current = model("current", "Current", true, ["low", "high"], "high");
    const models = holding();

    const fake = fakeApi({
      availability: async () => report({ codex: "ready" }),
      models: (_, harness) => models.hold(() => listed(harness, [current, previous])),
      refuseStart: true,
    });

    rememberModels("unconfirmed", "codex", [previous]);

    const screen = open({
      hosts: () => [{ ...host("unconfirmed"), sessions: [] }],
      api: () => fake.api,
    });

    const shown = () => [
      screen.current().sheet?.label,
      rowsChecked(screen, ["Previous", "Current"]),
    ];

    await screen.settle();
    screen.current().sheet?.setOpen(true);

    const pending = shown();

    await typeAndSend(screen);
    models.release();
    await screen.settle();

    await screen.current().session.send();
    expect(startedWith(fake.started[1])).toMatchObject({ model: "current", effort: "high" });
    expect([pending, startedWith(fake.started[0])?.model, shown()]).toEqual([
      ["Default", []],
      null,
      ["Current", ["Current"]],
    ]);
  });

  test("an effort picked on one Model, carried to a Model that doesn't take it, is sent as the effort the sheet selects", async () => {
    const deep = model("deep", "Deep 1", true, ["low", "medium", "high"], "medium");

    const quick = model("quick", "Quick 1", false, ["low", "medium"], "medium");

    const fake = fakeApi({
      availability: async () => report({ codex: "ready" }),
      models: async (_, harness) => listed(harness, [deep, quick]),
    });

    const screen = open({
      hosts: () => [{ ...host("effort"), sessions: [] }],
      api: () => fake.api,
    });

    await screen.settle();
    screen.current().sheet?.setOpen(true);
    effortPills(screen)
      .find((pill) => pill.effort === "high")
      ?.press?.();
    modelRows(screen, ["Quick 1"])[0]?.props.onPress?.();

    const selected = effortPills(screen)
      .filter((pill) => pill.selected)
      .map((pill) => pill.effort);

    await typeAndSend(screen);

    expect([selected, startedWith(fake.started[0])]).toEqual([
      ["medium"],
      {
        harness: "codex",
        model: "quick",
        effort: "medium",
        daybreak: false,
        permissionMode: "auto",
      },
    ]);
  });

  test.each(["the Host reconnects", "the Host API is replaced"] as const)(
    "when %s while Models are being listed, they are asked for again and the old answers are dropped",
    async (how) => {
      const hostId = how === "the Host reconnects" ? "relist-drop" : "relist-api";
      const stale = model("stale", "Stale", true);

      const calls: Array<{
        readonly harness: string;
        readonly answer: (models: HarnessModels) => void;
        readonly fail: (failure: Error) => void;
      }> = [];

      const fake = fakeApi({
        availability: async () => READY,
        models: (_, harness) =>
          new Promise((answer, fail) => {
            calls.push({ harness, answer, fail });
          }),
      });

      let on = host(hostId);
      let api = fake.api;
      const screen = open({ hosts: () => [on], api: () => api });

      await screen.settle();

      if (how === "the Host reconnects") {
        on = { ...on, connected: false };
        screen.rerender();
        on = { ...on, connected: true };
      } else api = { ...fake.api };

      screen.rerender();
      await screen.settle();

      const [oldClaude, oldCodex, ...renewed] = calls;

      oldClaude?.answer(listed("claude", [stale]));
      oldCodex?.fail(new Error("No connection"));
      await screen.settle();
      screen.current().sheet?.setOpen(true);

      const late = [
        screen.current().sheet?.label,
        screen.current().session.choice.modelOf("codex").status,
        modelsFor(hostId, "claude", []),
      ];

      renewed.find((call) => call.harness === "claude")?.answer(claudeOnly("claude"));
      await typeAndSend(screen);

      expect([
        [oldClaude?.harness, oldCodex?.harness, ...renewed.map((call) => call.harness)],
        late,
        startedWith(fake.started[0])?.model,
        modelsFor(hostId, "claude", []),
      ]).toEqual([
        ["claude", "codex", "claude", "codex"],
        ["Checking models…", "pending", []],
        "sonnet",
        [OPUS, SONNET],
      ]);
    }
  );

  test("each Host keeps the permission mode picked on it: back on the first, the chip and StartSession carry its mode", async () => {
    const fake = fakeApi({ availability: async () => READY });

    const screen = open({
      hosts: () => [host("perm-a"), host("perm-b")],
      api: () => fake.api,
    });

    const pickMode = (title: string) => {
      permissionChip(screen)?.props.onPress?.();
      visible(screen.current().chip)
        .find((e) => e.props.title === title)
        ?.props.onPress?.();
    };

    await screen.settle();
    pickMode("Supervised");
    screen.current().session.pick({ hostId: "perm-b", workspaceId: "perm-b-w" });
    await screen.settle();
    pickMode("Plan");
    screen.current().session.pick({ hostId: "perm-a", workspaceId: "perm-a-w" });
    await screen.settle();

    const chip = permissionChip(screen)?.props.accessibilityLabel;

    await typeAndSend(screen);

    expect([chip, startedWith(fake.started[0])?.permissionMode]).toEqual([
      "Permissions: Supervised",
      "supervised",
    ]);
  });
});
