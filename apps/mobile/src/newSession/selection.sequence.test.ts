/**
 * Random event orders against the mounted screen: taps on cards, Models, efforts and permission
 * modes, feed changes, reconnects, late, failed and throwing answers, Host switches, Check again and a
 * replaced Host API. After every event, Send dispatches what the screen shows; a failure names its seed.
 */
import { expect, test } from "bun:test";
import type { HostHarnesses, Model, PermissionMode } from "@polaris/protocol";
import { modelsFor, rememberModels } from "../composer/modelNames.ts";
import type { NewSessionApi } from "./api.ts";
import {
  cardsOf,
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
  startedWith,
  visible,
} from "./mounted.testing.ts";
import { PERMISSION_MODES, type SheetHost } from "./model.ts";

const SONNET = model("sonnet", "Sonnet 5.5", false, ["low", "medium", "high"], "high");

const GPT = model("openai/gpt-5.5", "GPT 5.5", true, ["low", "high"], null, "available");

const INCONSISTENT = model("quick", "Quick", true, ["low", "medium"], "high");

const LUNA = model("luna", "GPT Luna", false, [], null, "available");

const PREVIOUS = model("previous", "Previous", true, ["high"], "high");

/** What an ask answers once its connection is gone: nothing the screen may show or keep. */
const STALE = model("stale", "Stale", true);

const ALL = [OPUS, SONNET, GPT, INCONSISTENT, LUNA, PREVIOUS];

const NAMES = ALL.map((m) => m.name);

const HARNESSES = ["claude", "codex", "opencode"];

/** mulberry32: the same seed gives the same run. */
const random = (seed: number) => {
  let a = seed;

  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);

    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const flush = async () => {
  for (let i = 0; i < 25; i += 1) await Promise.resolve();
};

type Answer = "now" | "hold" | "fail";

/** One run's Hosts, the Host API's mood, and what the taps so far ask Send to carry. */
const world = (seed: number) => {
  const next = random(seed);
  const pick = <T>(from: ReadonlyArray<T>): T | undefined => from[Math.floor(next() * from.length)];
  const ids = [`seq-${seed}-a`, `seq-${seed}-b`] as const;

  // OpenCode offers variants without a default effort; another Harness can name an unsupported one.
  const listing = (harness: string): ReadonlyArray<Model> => {
    if (harness === "claude") return pick([[OPUS, SONNET], [SONNET], []]) ?? [];

    if (harness === "opencode") return pick([[GPT], []]) ?? [];

    return pick([[INCONSISTENT, LUNA], [GPT, LUNA], [LUNA], []]) ?? [];
  };

  // The second Host has no plan mode: its chip never offers Plan.
  const hosts = new Map<string, SheetHost>([
    [
      ids[0],
      {
        ...host(ids[0]),
        capabilities: ["session.plan-mode", "session.daybreak"],
        sessions: seed % 2 === 0 ? [] : [ran(ids[0], "codex", null, "2026-12-14T09:00:00Z")],
      },
    ],
    [ids[1], { ...host(ids[1]), capabilities: [] }],
  ]);

  /** Counts each Host's connections; an ask answered on a later one answers `STALE`. */
  const epochs = new Map<string, number>();
  const epochOf = (hostId: string) => epochs.get(hostId) ?? 0;
  const renew = (hostId: string) => epochs.set(hostId, epochOf(hostId) + 1);
  const reports = holding();
  const listings = holding();
  let availability: Answer = "now";
  let models: Answer | "throw" = "now";
  let clock = 0;

  const reportOf = (hostId: string): HostHarnesses =>
    hostId === ids[0] ? READY : report({ claude: "ready", opencode: "ready" });

  const answered = <T>(how: Answer, waiting: ReturnType<typeof holding>, answer: () => T) => {
    if (how === "fail") return Promise.reject(new Error("timed out"));

    return how === "hold" ? waiting.hold(answer) : Promise.resolve(answer());
  };

  const fake = fakeApi({
    refuseStart: true,
    availability: (hostId) => answered(availability, reports, () => reportOf(hostId)),
    models: (hostId, harness) => {
      if (models === "throw") throw new Error("No connection");
      const asked = epochOf(hostId);

      const rows = listing(harness);

      return answered(models, listings, () =>
        listed(harness, epochOf(hostId) === asked ? rows : [STALE])
      );
    },
  });

  let api: NewSessionApi = fake.api;

  const change = (hostId: string, to: (was: SheetHost) => SheetHost) => {
    const was = hosts.get(hostId);

    if (was !== undefined) hosts.set(hostId, to(was));
  };

  return {
    next,
    pick,
    ids,
    fake,
    hosts: () => [...hosts.values()],
    api: () => api,
    /** The Harness, Models and permission mode the taps on each Host asked for. */
    asked: {
      harness: new Map<string, string>(),
      model: new Map<string, string>(),
      permission: new Map<string, PermissionMode>(),
    },
    checkAgains: new Map<string, number>(),
    swapApi: () => {
      api = { ...fake.api };
      ids.forEach(renew);
    },
    release: () => {
      reports.release();
      listings.release();
    },
    mood: () => {
      availability = pick(["now", "now", "hold", "fail"]) ?? "now";
      models = pick(["now", "now", "hold", "fail", "throw"]) ?? "now";
    },
    connect: (hostId: string, connected: boolean) => {
      if (!connected) renew(hostId);
      change(hostId, (was) => ({ ...was, connected, state: connected ? "connected" : "offline" }));
    },
    ranOn: (hostId: string) => {
      const harness = pick(HARNESSES) ?? "claude";
      const id = pick([null, ...listing(harness).map((m) => String(m.id))]) ?? null;

      clock += 1;
      const at = `2026-12-15T10:${String(clock).padStart(2, "0")}:00Z`;

      change(hostId, (was) => ({
        ...was,
        sessions: [...was.sessions, ran(hostId, harness, id, at)],
      }));
    },
  };
};

/** A permission mode by its label on the chip and in its sheet. */
const MODE_OF = new Map<string | undefined, PermissionMode>(
  PERMISSION_MODES.map((p) => [p.label, p.mode])
);

const LABEL_OF = new Map<string, string>(PERMISSION_MODES.map((p) => [p.mode, p.label]));

type World = ReturnType<typeof world>;

type Mounted = ReturnType<typeof open>;

/** The events a run draws from; each returns what it did, or null when the screen doesn't offer it. */
const EVENTS: ReadonlyArray<(w: World, screen: Mounted) => string | null> = [
  (w, screen) => {
    const { session } = screen.current();
    const card = w.pick(cardsOf(session));
    const kind = card?.props.option?.kind;

    if (session.host === null || kind === undefined) return null;
    card?.props.onSelect?.();
    w.asked.harness.set(session.host.hostId, kind);

    return `card ${kind}`;
  },
  (w, screen) => {
    const { session, sheet } = screen.current();
    const row = w.pick(modelRows(screen, NAMES));
    const picked = ALL.find((m) => m.name === row?.props.title);

    if (session.host === null || sheet === null || picked === undefined) return null;
    row?.props.onPress?.();
    w.asked.harness.set(session.host.hostId, sheet.harness);
    w.asked.model.set(`${session.host.hostId}/${sheet.harness}`, picked.id);

    return `model ${picked.id} on ${sheet.harness}`;
  },
  (w, screen) => {
    const { session, sheet, modelSheet } = screen.current();
    const other = w.pick(sheet?.forkTo ?? []);
    const row = visible(modelSheet).find((e) => e.props.title === other?.name);

    if (session.host === null || other === undefined || row === undefined) return null;
    row.props.onPress?.();
    w.asked.harness.set(session.host.hostId, other.kind);

    return `sheet harness ${other.kind}`;
  },
  (w) => {
    const hostId = w.pick(w.ids) ?? w.ids[0];

    w.ranOn(hostId);

    return `a session ran on ${hostId}`;
  },
  (w) => {
    const hostId = w.pick(w.ids) ?? w.ids[0];
    const connected = w.hosts().find((h) => h.hostId === hostId)?.connected === false;

    w.connect(hostId, connected);

    return `${hostId} ${connected ? "reconnects" : "drops"}`;
  },
  (w) => {
    w.release();

    return "held answers arrive";
  },
  (w) => {
    w.mood();

    return "the Host API's answers change";
  },
  (w, screen) => {
    const to = w.pick(w.hosts().filter((h) => h.connected));

    if (to === undefined) return null;
    screen.current().session.pick({ hostId: to.hostId, workspaceId: `${to.hostId}-w` });

    return `place ${to.hostId}`;
  },
  (w, screen) => {
    const { session } = screen.current();
    const offered = ["failed", "setup", "none-ready"].includes(session.blocker?.kind ?? "");

    if (session.host === null || !offered) return null;
    session.choice.refresh();
    w.checkAgains.set(session.host.hostId, (w.checkAgains.get(session.host.hostId) ?? 0) + 1);

    return "Check again";
  },
  (w) => {
    w.swapApi();

    return "the Host API is replaced";
  },
  (w, screen) => {
    const { session, sheet } = screen.current();
    const pill = w.pick(effortPills(screen).filter((option) => option.press !== undefined));

    if (session.host === null || sheet === null || pill?.model === undefined) return null;
    pill.press?.();
    w.asked.harness.set(session.host.hostId, sheet.harness);
    w.asked.model.set(`${session.host.hostId}/${sheet.harness}`, pill.model.id);

    return `effort ${pill.effort} on ${pill.model.id}`;
  },
  (w, screen) => {
    const { session, sheet } = screen.current();
    const toggle = daybreakRow(screen);

    if (!toggle || toggle.props.disabled || !session.host || !sheet?.model) return null;
    toggle.props.onPress?.();
    w.asked.harness.set(session.host.hostId, sheet.harness);
    w.asked.model.set(`${session.host.hostId}/${sheet.harness}`, sheet.model.id);

    return `Daybreak ${toggle.props.on ? "off" : "on"} on ${sheet.model.id}`;
  },
  (w, screen) => {
    const { session } = screen.current();

    if (session.host === null) return null;
    permissionChip(screen)?.props.onPress?.();
    const option = w.pick(visible(screen.current().chip).filter((e) => MODE_OF.has(e.props.title)));
    const mode = MODE_OF.get(option?.props.title);

    if (mode === undefined) return null;
    option?.props.onPress?.();
    w.asked.permission.set(session.host.hostId, mode);

    return `permission ${mode}`;
  },
];

/** A retired ask's answer reached the Models kept for other screens. */
const keptStale = (w: World) =>
  w.ids.some((hostId) =>
    HARNESSES.some((harness) => modelsFor(hostId, harness, []).includes(STALE))
  );

const daybreakRow = (screen: Mounted) => modelRows(screen, ["Daybreak"])[0];

/** What the card, the chip and the sheet show now, read before Send runs. */
const shownOn = (screen: Mounted) => {
  const { session, modelChip } = screen.current();
  const selected = cardsOf(session).filter((card) => card.props.selected === true);
  const [card] = selected;

  return {
    hostId: session.host?.hostId ?? null,
    why: session.why,
    loaded: session.choice.load.kind === "loaded",
    chosen: session.choice.harness,
    connected: session.host?.connected === true,
    harness: modelChip?.harness ?? null,
    label: modelChip?.label ?? null,
    selected: selected.map((c) => c.props.option?.kind),
    caption: card?.props.option?.startable === true ? card.props.caption : undefined,
    checked: modelRows(screen, NAMES)
      .filter((row) => row.props.on === true)
      .map((row) => row.props.title),
    efforts: effortPills(screen)
      .filter((pill) => pill.selected)
      .map((pill) => pill.effort),
    permission: permissionChip(screen)?.props.accessibilityLabel,
    daybreak: daybreakRow(screen)?.props.on === true,
    stale: modelRows(screen, [STALE.name]).length > 0,
  };
};

type Shown = ReturnType<typeof shownOn>;

const checkShown = (w: World, shown: Shown) => {
  const wanted = shown.hostId === null ? undefined : w.asked.harness.get(shown.hostId);

  expect(shown.stale || keptStale(w)).toBe(false);
  expect(shown.label).not.toBe(STALE.name);
  expect(shown.selected).toEqual(shown.harness === null ? [] : [shown.harness]);

  if (shown.loaded && wanted !== undefined) expect(shown.chosen).toBe(wanted);
  expect(shown.harness).toBe(shown.connected ? shown.chosen : null);

  if (shown.caption !== undefined) expect(shown.label).toBe(shown.caption);

  if (shown.label === "Checking models…") expect(shown.checked).toEqual([]);
};

/** Compare the entire rendered choice to the command, including the absence of a check or pill. */
const checkSelection = (w: World, shown: Shown, sent: ReturnType<typeof startedWith>) => {
  checkShown(w, shown);

  if (shown.why !== null) {
    expect(sent).toBeNull();

    return;
  }

  if (sent === null) throw new Error("Send was on but dispatched nothing");
  const name = sent.model === null ? null : ALL.find((m) => m.id === sent.model)?.name;
  const tapped = w.asked.model.get(`${shown.hostId}/${sent.harness}`);
  const mode = shown.hostId === null ? undefined : w.asked.permission.get(shown.hostId);

  if (name === undefined) throw new Error(`Unexpected Model: ${sent.model}`);

  if (tapped !== undefined) expect(sent.model).toBe(tapped);

  if (mode !== undefined) expect(sent.permissionMode).toBe(mode);

  expect({
    harness: shown.harness,
    caption: shown.caption,
    chip: shown.label,
    checked: shown.checked,
    efforts: shown.efforts,
    permission: shown.permission,
    daybreak: shown.daybreak,
  }).toEqual({
    harness: sent.harness,
    caption: name ?? "Default",
    chip: name ?? "Default",
    checked: name === null ? [] : [name],
    efforts: sent.effort === null ? [] : [sent.effort],
    permission: `Permissions: ${LABEL_OF.get(sent.permissionMode)}`,
    daybreak: sent.daybreak,
  });
};

/** A fresh probe that no Check again on that Host asked for. */
const probedWrong = (w: World): ReadonlyArray<string> =>
  w.ids.flatMap((hostId) => {
    const fresh = w.fake.checks.filter((check) => check === `${hostId} fresh`).length;
    const tapped = w.checkAgains.get(hostId) ?? 0;

    return fresh > tapped ? [`${hostId}: ${fresh} fresh probes for ${tapped} Check again`] : [];
  });

/** Looks at the screen, then taps Send, and says what disagreed. */
const look = async (w: World, screen: Mounted, seen: Set<string>) => {
  if (screen.current().session.draft.text === "") {
    screen.current().session.draft.setText("Fix the relay");
    await flush();
  }

  if (screen.current().sheet?.open === false) screen.current().modelChip?.onPress?.();
  const shown = shownOn(screen);

  if (shown.why === null && shown.label !== null) seen.add(shown.label);

  if (
    screen.current().session.choice.chosen?.status === "unlisted" &&
    modelRows(screen, [PREVIOUS.name]).length > 0
  )
    seen.add("empty with cache");

  if (shown.why === null && shown.daybreak) seen.add("Daybreak on");
  const before = w.fake.started.length;

  await screen.current().session.send();
  const sent = w.fake.started.length > before ? startedWith(w.fake.started.at(-1)) : null;

  checkSelection(w, shown, sent);
  expect(probedWrong(w)).toEqual([]);
};

const STEPS = 40;

const run = async (seed: number, seen: Set<string>) => {
  const w = world(seed);
  const trace: Array<string> = [];

  // Another screen may have listed only part of what this Host's Harness lists, or what it listed once.
  if (w.next() < 0.5) rememberModels(w.ids[0], "claude", [OPUS]);

  rememberModels(w.ids[0], "codex", [PREVIOUS, LUNA]);
  rememberModels(w.ids[1], "opencode", [PREVIOUS]);

  // Half the runs open on a Host API that is already slow or failing.
  if (w.next() < 0.5) w.mood();
  const screen = open({ hosts: w.hosts, api: w.api });

  for (let step = 0; step < STEPS; step += 1) {
    const did = w.pick(EVENTS)?.(w, screen) ?? null;

    trace.push(did ?? "wait");
    screen.rerender();

    if (w.next() < 0.6) await flush();

    try {
      await look(w, screen, seen);
    } catch (cause) {
      throw new Error(`seed ${seed}: ${trace.join(" → ")}`, { cause });
    }
  }
};

const SEEDS = Array.from({ length: 60 }, (_, i) => i + 1);

test("across random event orders, Send dispatches the Harness, Model, effort, Daybreak and permission mode the screen shows", async () => {
  const seen = new Set<string>();

  for (const seed of SEEDS) await run(seed, seen);

  for (const scenario of ["empty with cache", GPT.name, INCONSISTENT.name, "Daybreak on"])
    expect([...seen]).toContain(scenario);
});

test("Daybreak on the displayed default pins it through a newer session, and an unsupported Model switches it off", async () => {
  const id = "daybreak-default";
  const sessions: SheetHost["sessions"][number][] = [];

  const fake = fakeApi({
    refuseStart: true,
    availability: async () => report({ codex: "ready" }),
    models: async (_, harness) => listed(harness, [GPT, LUNA, SONNET]),
  });

  const screen = open({
    hosts: () => [{ ...host(id), sessions, capabilities: ["session.daybreak"] }],
    api: () => fake.api,
  });

  await screen.settle();
  screen.current().session.draft.setText("Fix the relay");
  screen.current().modelChip?.onPress?.();
  expect(daybreakRow(screen)?.props.on).toBe(false);
  daybreakRow(screen)?.props.onPress?.();
  sessions.push(ran(id, "codex", LUNA.id, "2026-12-15T10:00:00Z"));
  screen.rerender();
  expect(shownOn(screen)).toMatchObject({ checked: [GPT.name], daybreak: true });
  await screen.current().session.send();
  expect(startedWith(fake.started[0])).toMatchObject({ model: GPT.id, daybreak: true });
  modelRows(screen, [SONNET.name])[0]?.props.onPress?.();
  expect(daybreakRow(screen)).toBeUndefined();
  await screen.current().session.send();
  expect(startedWith(fake.started[1])).toMatchObject({ model: SONNET.id });
  expect(fake.started[1]).not.toHaveProperty("daybreak");
});
