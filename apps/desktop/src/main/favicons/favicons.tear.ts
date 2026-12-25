/**
 * Tear model of the favicon cache (ADR 0143, 0169): rows ask for sites at once, sites answer in
 * any order with an icon, with none, or not at all, time passes, and the app restarts over the
 * same file. The model counts what the network saw; it never looks inside the cache.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { Favicon } from "../../shared/faviconContract.ts";
import { createFavicons, type FaviconLimits, type Favicons } from "./index.ts";

const SITES = ["a.example", "b.example", "c.example", "d.example", "e.example"] as const;

type Site = (typeof SITES)[number];

const ICON_SIZE = 40;

const LIMITS: FaviconLimits = {
  active: 2,
  entries: 3,
  size: ICON_SIZE * 2,
  iconMs: 100,
  noIconMs: 50,
  unreachableMs: 10,
};

type Outcome = "icon" | "none" | "unreachable";

type Act =
  | { readonly op: "get"; readonly site: Site }
  | { readonly op: "answer"; readonly index: number; readonly outcome: Outcome }
  | { readonly op: "wait"; readonly ms: number }
  | { readonly op: "restart" };

interface Call {
  readonly site: Site;
  readonly run: number;
  readonly settle: (outcome: Outcome) => void;
}

interface App {
  favicons: Favicons;
  /** Which launch of the app this is; an answer to an earlier one reaches nobody. */
  run: number;
  now: number;
  text: string | null;
  readonly calls: Array<Call>;
  readonly gets: Array<Promise<void>>;
  /** Each site's last answer in this launch, and when. */
  readonly answered: Map<Site, { readonly outcome: Outcome; readonly at: number }>;
  readonly faults: Array<string>;
}

interface Snap {
  readonly out: ReadonlyArray<Site>;
  readonly kept: number;
  readonly size: number;
  readonly keptWithout: ReadonlyArray<string>;
  readonly faults: ReadonlyArray<string>;
}

/** A site's icon names it, so one site's answer given for another shows. */
const iconOf = (site: string): Favicon => ({
  src: `data:image/png;base64,${btoa(site)}`.padEnd(ICON_SIZE, "="),
  tone: "mixed",
});

/** Of the sites that couldn't be reached, the newest few are remembered, each for its time. */
const missHolds = (app: App, site: Site) => {
  const missed = [...app.answered].filter(([, { outcome }]) => outcome === "unreachable");

  return missed
    .slice(-LIMITS.entries)
    .some(([name, { at }]) => name === site && app.now - at < LIMITS.unreachableMs);
};

const launch = (app: App): Favicons => {
  const run = ++app.run;

  return createFavicons({
    limits: LIMITS,
    now: () => app.now,
    file: {
      read: async () => app.text,
      write: async (text) => {
        if (run === app.run) app.text = text;
      },
    },
    ask: (name) => {
      const site = SITES.find((s) => s === name) ?? "a.example";

      if (missHolds(app, site)) app.faults.push(`${site} was asked again too soon`);

      return new Promise((resolve, reject) =>
        app.calls.push({
          site,
          run,
          settle: (outcome) => {
            if (run === app.run) {
              app.answered.delete(site);
              app.answered.set(site, { outcome, at: app.now });
            }

            if (outcome === "unreachable") reject(new Error("offline"));
            else resolve(outcome === "icon" ? iconOf(site) : null);
          },
        })
      );
    },
  });
};

/** A row's answer: that site's own icon, or null; an icon only if the site ever gave one. */
const get = (app: App, site: Site) => {
  app.gets.push(
    app.favicons.get(site).then((icon) => {
      if (icon !== null && icon.src !== iconOf(site).src)
        app.faults.push(`${site} was shown another site's icon`);
    })
  );
};

const Kept = (text: string | null): ReadonlyArray<{ host: string; icon: Favicon | null }> =>
  // SAFETY: the cache wrote this text with its own schema, which the unit tests cover.
  text === null
    ? []
    : (JSON.parse(text) as { sites: Array<{ host: string; icon: Favicon | null }> }).sites;

const cache = host<App, Act, null, Snap>({
  open: () => {
    const app: App = {
      favicons: { get: async () => null, settled: async () => undefined },
      run: 0,
      now: 1000,
      text: null,
      calls: [],
      gets: [],
      answered: new Map(),
      faults: [],
    };

    app.favicons = launch(app);

    return app;
  },
  act(app, act) {
    switch (act.op) {
      case "get":
        get(app, act.site);
        break;
      case "answer":
        app.calls.splice(act.index, 1)[0]?.settle(act.outcome);
        break;
      case "wait":
        app.now += act.ms;
        break;
      case "restart":
        app.answered.clear();
        app.favicons = launch(app);
        break;
    }

    return null;
  },
  observe: (app) => {
    const kept = Kept(app.text);
    const out = app.calls.filter((c) => c.run === app.run).map((c) => c.site);

    return {
      out,
      kept: kept.length,
      size: kept.reduce((sum, { icon }) => sum + (icon?.src.length ?? 0), 0),
      // The file is written once no site is being asked, so only then does it say what is kept.
      keptWithout: kept.flatMap(({ host: site, icon }) =>
        out.length === 0 &&
        icon !== null &&
        app.answered.get(SITES.find((s) => s === site) ?? "a.example")?.outcome === "none"
          ? [site]
          : []
      ),
      faults: app.faults,
    };
  },
  async close(app) {
    while (app.calls.length > 0) {
      app.calls.shift()?.settle("none");
      await Promise.resolve();
      await app.favicons.settled();
    }

    await Promise.all(app.gets);
  },
});

const OUTCOMES = ["icon", "none", "unreachable"] as const;

export default test<Act, Record<never, never>, { cache: typeof cache }>({
  id: "favicon-cache",
  maxSteps: 24,
  concurrency: 3,
  hosts: { cache },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const answers = w.apps.cache.calls.flatMap((_, index) =>
      OUTCOMES.map((outcome) =>
        choice<Act>({ op: "answer", index, outcome }, outcome === "icon" ? 4 : 1)
      )
    );

    return [
      ...SITES.map((site) => choice<Act>({ op: "get", site }, 2)),
      ...answers,
      choice<Act>({ op: "wait", ms: 9 }, 1),
      choice<Act>({ op: "wait", ms: 60 }, 1),
      choice<Act>({ op: "restart" }, 1),
    ];
  },
  act(w, act) {
    w.hosts.cache.send(act);
  },
  check(w) {
    const { out, kept, size, keptWithout, faults } = w.snapshots.cache;

    expect(new Set(out).size, "one-request-per-site").toEqual(out.length);
    expect(out.length <= LIMITS.active, "few-sites-at-once").toEqual(true);
    expect(kept <= LIMITS.entries && size <= LIMITS.size, "the-cap-holds").toEqual(true);
    expect(keptWithout, "no-icon-kept-after-the-site-said-none").toEqual([]);
    expect(faults, "answers-are-the-sites-own-and-held").toEqual([]);
  },
});
