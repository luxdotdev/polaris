/**
 * Random event orders against the mounted screen: taps on cards, Models, efforts and permission
 * modes, feed changes, reconnects, late, failed and throwing answers, Host switches, Check again and a
 * replaced Host API. After every event, Send dispatches what the screen shows; a failure names its seed.
 */
import { expect, test } from "bun:test";
import type { HostHarnesses, Model } from "@polaris/protocol";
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

/** Sonnet takes three efforts and runs on high; GPT takes two and names no default; the rest none. */
const SONNET = model("sonnet", "Sonnet 5.5", false, ["low", "medium", "high"], "high");

const GPT = model("gpt", "GPT 6.3", true, ["low", "medium"]);

const LUNA = model("luna", "GPT Luna");

const MODELS = new Map<string, ReadonlyArray<Model>>([
  ["claude", [OPUS, SONNET]],
  ["codex", [GPT, LUNA]],
  ["opencode", []],
]);

/** Codex's default as another screen was listed it before; this Host no longer lists it. */
const PREVIOUS = model("previous", "Previous", true, ["high"]);

/** What an ask answers once its connection is gone: nothing the screen may show or keep. */
const STALE = model("stale", "Stale", true);

const ALL = [...[...MODELS.values()].flat(), PREVIOUS];

const NAMES = ALL.map((m) => m.name);

const PENDING = "Checking models…";

/** The chip's words for a Model id Send carried; null (the default) reads as its name or "Default". */
const labelsFor = (harness: string, id: string | null): ReadonlyArray<string> =>
  id === null
    ? ["Default", ...(MODELS.get(harness) ?? []).filter((m) => m.isDefault).map((m) => m.name)]
    : ALL.flatMap((m) => (m.id === id ? [m.name] : []));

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

  // The second Host has no plan mode: its chip never offers Plan.
  const hosts = new Map<string, SheetHost>([
    [ids[0], host(ids[0])],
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

      return answered(models, listings, () =>
        listed(harness, epochOf(hostId) === asked ? (MODELS.get(harness) ?? []) : [STALE])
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
      permission: new Map<string, string>(),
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
      const harness = pick([...MODELS.keys()]) ?? "claude";
      const id = pick([null, ...(MODELS.get(harness) ?? []).map((m) => String(m.id))]) ?? null;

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
const MODE_OF = new Map<string | undefined, string>(PERMISSION_MODES.map((p) => [p.label, p.mode]));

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
    const pill = w.pick(effortPills(screen));

    if (session.host === null || sheet === null || pill?.model === undefined) return null;
    pill.press?.();
    w.asked.harness.set(session.host.hostId, sheet.harness);
    w.asked.model.set(`${session.host.hostId}/${sheet.harness}`, pill.model.id);

    return `effort ${pill.effort} on ${pill.model.id}`;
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
    [...MODELS.keys()].some((harness) => modelsFor(hostId, harness, []).includes(STALE))
  );

/** What the card, the chip and the sheet show now, read before Send runs. */
const shownOn = (screen: Mounted) => {
  const { session, sheet } = screen.current();
  const selected = cardsOf(session).filter((card) => card.props.selected === true);
  const [card] = selected;

  return {
    hostId: session.host?.hostId ?? null,
    why: session.why,
    loaded: session.choice.load.kind === "loaded",
    harness: sheet?.harness ?? null,
    label: sheet?.label ?? null,
    selected: selected.map((c) => c.props.option?.kind),
    caption: card?.props.option?.startable === true ? card.props.caption : undefined,
    checked: modelRows(screen, NAMES)
      .filter((row) => row.props.on === true)
      .map((row) => row.props.title),
    efforts: effortPills(screen)
      .filter((pill) => pill.selected)
      .map((pill) => pill.effort),
    permission: permissionChip(screen)?.props.accessibilityLabel,
    stale: modelRows(screen, [STALE.name]).length > 0,
  };
};

type Shown = ReturnType<typeof shownOn>;

/** What the screen shows disagreeing with itself or with the taps; empty when it holds together. */
const showsWrong = (w: World, shown: Shown): ReadonlyArray<string> => {
  const wanted = shown.hostId === null ? undefined : w.asked.harness.get(shown.hostId);

  return [
    shown.selected.length > 1 ? `two cards selected: ${shown.selected.join(", ")}` : null,
    shown.selected.some((kind) => kind !== shown.harness)
      ? `the card is ${shown.selected.join()} but the chip is ${shown.harness}`
      : null,
    shown.caption !== undefined && shown.caption !== shown.label
      ? `the card says ${shown.caption} but the chip says ${shown.label}`
      : null,
    shown.label === PENDING && shown.checked.length > 0
      ? `${shown.checked.join()} is checked while Models are being listed`
      : null,
    shown.loaded && wanted !== undefined && shown.harness !== wanted
      ? `${wanted} was tapped but the chip is ${shown.harness}`
      : null,
    shown.stale || shown.label === STALE.name || shown.caption === STALE.name
      ? "a Models answer from a connection since dropped is shown"
      : null,
    shown.efforts.length > 1 ? `two efforts selected: ${shown.efforts.join(", ")}` : null,
    keptStale(w)
      ? "a Models answer from a connection since dropped is kept for other screens"
      : null,
  ].filter((line) => line !== null);
};

/** What Send dispatched as effort and permission mode disagreeing with the sheet's pill and the chip. */
const sentAsideWrong = (
  w: World,
  shown: Shown,
  sent: NonNullable<ReturnType<typeof startedWith>>
) => {
  const mode = shown.hostId === null ? undefined : w.asked.permission.get(shown.hostId);
  // With the default Model none is sent: the pill is that Model's own default.
  const effortShown = sent.model === null ? [] : shown.efforts;

  const effortOff =
    sent.effort === null ? effortShown.length > 0 : effortShown.join() !== sent.effort;

  return [
    effortOff
      ? `sent effort ${sent.effort ?? "none"} on ${sent.model ?? "the default"}, the sheet selected ${shown.efforts.join() || "none"}`
      : null,
    shown.permission !== `Permissions: ${LABEL_OF.get(sent.permissionMode)}`
      ? `sent ${sent.permissionMode}, the chip said ${shown.permission}`
      : null,
    mode !== undefined && sent.permissionMode !== mode
      ? `sent ${sent.permissionMode}, but ${mode} was tapped on this Host`
      : null,
  ].filter((line) => line !== null);
};

/** What Send dispatched disagreeing with what was shown when it was tapped. */
const sentWrong = (w: World, shown: Shown, sent: ReturnType<typeof startedWith>) => {
  if (sent === null)
    return shown.why === null
      ? ["Send was on, the prompt written, and nothing was dispatched"]
      : [];

  const names = labelsFor(sent.harness, sent.model);
  const tapped = w.asked.model.get(`${shown.hostId}/${sent.harness}`);

  return [
    shown.why !== null ? `Send was off (${shown.why}) yet it dispatched` : null,
    sent.harness !== shown.harness ? `sent ${sent.harness}, the chip was ${shown.harness}` : null,
    shown.label === null || !names.includes(shown.label)
      ? `sent ${sent.model ?? "the default"}, the chip said ${shown.label}`
      : null,
    shown.checked.some((name) => name === undefined || !names.includes(name))
      ? `sent ${sent.model ?? "the default"}, the sheet checked ${shown.checked.join()}`
      : null,
    tapped !== undefined && sent.model !== tapped
      ? `sent ${sent.model ?? "the default"}, but ${tapped} was tapped`
      : null,
    ...sentAsideWrong(w, shown, sent),
  ].filter((line) => line !== null);
};

/** A fresh probe that no Check again on that Host asked for. */
const probedWrong = (w: World): ReadonlyArray<string> =>
  w.ids.flatMap((hostId) => {
    const fresh = w.fake.checks.filter((check) => check === `${hostId} fresh`).length;
    const tapped = w.checkAgains.get(hostId) ?? 0;

    return fresh > tapped ? [`${hostId}: ${fresh} fresh probes for ${tapped} Check again`] : [];
  });

/** Looks at the screen, then taps Send, and says what disagreed. */
const look = async (w: World, screen: Mounted): Promise<ReadonlyArray<string>> => {
  if (screen.current().session.draft.text === "") {
    screen.current().session.draft.setText("Fix the relay");
    await flush();
  }

  if (screen.current().sheet?.open === false) screen.current().sheet?.setOpen(true);
  const shown = shownOn(screen);
  const before = w.fake.started.length;

  await screen.current().session.send();
  const sent = w.fake.started.length > before ? startedWith(w.fake.started.at(-1)) : null;

  return [...showsWrong(w, shown), ...sentWrong(w, shown, sent), ...probedWrong(w)];
};

const STEPS = 40;

/** One run; null when everything held, else the seed, the events so far and what disagreed. */
const run = async (seed: number): Promise<string | null> => {
  const w = world(seed);
  const trace: Array<string> = [];

  // Another screen may have listed only part of what this Host's Harness lists, or what it listed once.
  if (w.next() < 0.5) rememberModels(w.ids[0], "claude", [OPUS]);

  rememberModels(w.ids[0], "codex", [PREVIOUS, LUNA]);

  // Half the runs open on a Host API that is already slow or failing.
  if (w.next() < 0.5) w.mood();
  const screen = open({ hosts: w.hosts, api: w.api });

  for (let step = 0; step < STEPS; step += 1) {
    const did = w.pick(EVENTS)?.(w, screen) ?? null;

    if (did === null) continue;
    trace.push(did);
    screen.rerender();

    if (w.next() < 0.6) await flush();
    const wrong = await look(w, screen);

    if (wrong.length > 0) return `seed ${seed}: ${trace.join(" → ")}: ${wrong.join("; ")}`;
  }

  return null;
};

/** Each run's seed. To replay a failure, leave only the seed its message names. */
const SEEDS = Array.from({ length: 60 }, (_, i) => i + 1);

test("across random event orders, Send dispatches the Harness, Model, effort and permission mode the screen shows", async () => {
  const failures: Array<string> = [];

  for (const seed of SEEDS) {
    const failed = await run(seed);

    if (failed !== null) failures.push(failed);
  }

  expect(failures).toEqual([]);
});
