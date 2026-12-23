/**
 * The constellation watch (17-8) under interleavings: status and lead reads answered out of order
 * or after their subscription closed, reads that run out of time and retry (ENG-1681), reconnects, another constellation opened, and unmounting.
 */
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import { Option } from "effect";
import { lastFollowed } from "./feed.ts";
import { follow, watchStore } from "./follow.ts";
import {
  answer,
  type FakeHost,
  fakeHost,
  leadSnapshot,
  settle,
  sourceNamed,
} from "./follow.testing.ts";

type Opened = "A" | "B";

interface App {
  readonly host: FakeHost;
  store: ReturnType<typeof watchStore>;
  opened: Opened;
  epoch: number;
  close: (() => void) | null;
  /** The previous subscription's cleanup, not run yet (a reconnect whose effects overlapped). */
  stale: (() => void) | null;
  /** Which subscription asked each status read. */
  readonly statusAskedBy: number[];
  /** Status reads whose time ran out: a late reply to one changes nothing. */
  readonly expired: Set<number>;
  /** The open subscription's last read ran out, and nothing fresh has come since. */
  behind: boolean;
  wrongBehind: string | null;
  /** A retry fired while behind and asked the Host nothing. */
  stuck: boolean;
  /** The open subscription has had its Snapshot: only its own values may show now. */
  heard: boolean;
  staleShown: string | null;
  /** The subscription whose status reply ran this step: lead reads it asks are its own. */
  asker: number | null;
  /** Snapshots the Host sent on the open subscription, so each is told apart. */
  sent: number;
  /** Which subscription asked each lead read, by the order subscriptions opened. */
  readonly leadAskedBy: number[];
  subscription: number;
  /** Lead reads answered while the subscription that asked them was still the open one. */
  landable: number[];
  unmounted: { readonly at: unknown } | null;
  changedAfterUnmount: boolean;
  otherShown: string | null;
}

type Act =
  | { readonly op: "snapshot" }
  | { readonly op: "status"; readonly index: number }
  | { readonly op: "lead"; readonly index: number }
  /** Every status read in flight runs out of time. */
  | { readonly op: "expire" }
  | { readonly op: "retry" }
  /** A new connection; `overlap` leaves the old subscription's cleanup for a later `cleanup`. */
  | { readonly op: "reconnect"; readonly overlap: boolean }
  | { readonly op: "cleanup" }
  | { readonly op: "open"; readonly opened: Opened }
  | { readonly op: "unmount" };

interface Snap {
  readonly unmounted: boolean;
  readonly pendingStatus: ReadonlyArray<number>;
  readonly pendingLeads: ReadonlyArray<number>;
  readonly otherShown: string | null;
  readonly staleShown: string | null;
  readonly wrongBehind: string | null;
  readonly stuck: boolean;
  readonly reading: boolean;
  readonly stalePending: boolean;
  readonly changedAfterUnmount: boolean;
  readonly lead: number | null;
  readonly newestLead: number | null;
}

const subscribe = (app: App, overlap = false) => {
  if (overlap) {
    app.stale?.();
    app.stale = app.close;
  } else app.close?.();
  app.subscription += 1;
  app.heard = false;
  app.behind = false;
  const { subscription } = app;
  const ask = app.store.open({ hostId: "mac", constellationId: app.opened, epoch: app.epoch });

  app.close = follow(app.host.client, ask, app.store.step, app.host.later, (stop, ms) => {
    app.statusAskedBy.push(subscription);

    return app.host.deadline(stop, ms);
  });
};

/** The open subscription's status read still waiting on the Host. */
const inFlight = (app: App): boolean =>
  app.statusAskedBy.some(
    (by, i) =>
      by === app.subscription && app.host.statusReads[i]?.answered === false && !app.expired.has(i)
  );

const expire = (app: App) => {
  if (inFlight(app)) app.behind = true;

  for (const [i, read] of app.host.statusReads.entries()) if (!read.answered) app.expired.add(i);
  app.host.expire();
};

const record = (app: App) => {
  if (app.unmounted !== null) {
    if (app.store.get() !== app.unmounted.at) app.changedAfterUnmount = true;

    return;
  }

  const shown = lastFollowed(app.store.get(), app.opened)?.source.constellation.name;

  if (shown === undefined) return;
  const [owner, subscription] = shown.split("/");

  if (owner !== app.opened) app.otherShown = `${shown} while ${app.opened} is open`;

  if (app.heard && Number(subscription) !== app.subscription)
    app.staleShown = `${shown} after subscription ${app.subscription} had its Snapshot`;
};

const open = (): App => {
  const app: App = {
    host: fakeHost(),
    store: watchStore("A"),
    opened: "A",
    epoch: 1,
    close: null,
    stale: null,
    statusAskedBy: [],
    expired: new Set(),
    behind: false,
    wrongBehind: null,
    stuck: false,
    heard: false,
    staleShown: null,
    asker: null,
    sent: 0,
    leadAskedBy: [],
    subscription: 0,
    landable: [],
    unmounted: null,
    changedAfterUnmount: false,
    otherShown: null,
  };

  app.store.subscribe(() => record(app));
  subscribe(app);

  return app;
};

const answerStatus = (app: App, index: number) => {
  const read = app.host.statusReads[index];

  app.asker = app.statusAskedBy[index] ?? null;

  if (app.asker === app.subscription && !app.expired.has(index)) app.behind = false;

  answer(read, sourceNamed(`${read?.for}/${app.statusAskedBy[index]}/status${index}`));
};

const run = (app: App, a: Act) => {
  if (a.op === "status") return answerStatus(app, a.index);

  if (a.op === "lead") {
    if (app.unmounted === null && app.leadAskedBy[a.index] === app.subscription)
      app.landable.push(a.index);

    return answer(app.host.leadReads[a.index], leadSnapshot(`lead${a.index}`));
  }

  if (a.op === "expire") return expire(app);

  if (a.op === "retry") return app.host.fire();

  if (app.unmounted !== null) return;

  if (a.op === "snapshot") {
    app.sent += 1;
    app.heard = true;
    app.behind = false;

    return app.host.snapshot(sourceNamed(`${app.opened}/${app.subscription}/snapshot${app.sent}`));
  }

  if (a.op === "cleanup") {
    app.stale?.();
    app.stale = null;

    return;
  }

  if (a.op === "unmount") {
    app.stale?.();
    app.close?.();
    app.unmounted = { at: app.store.get() };

    return;
  }

  if (a.op === "open") app.opened = a.opened;
  app.epoch += 1;
  subscribe(app, a.op === "reconnect" && a.overlap);
};

const leadIndex = (app: App): number | null => {
  const model = Option.getOrNull(app.store.get().feed.value)?.lead?.model;

  return model == null ? null : Number(model.replace("lead", ""));
};

const observe = (app: App): Snap => {
  const lead = leadIndex(app);
  const says = Option.getOrNull(app.store.get().feed.value)?.behind ?? false;

  if (app.unmounted === null && app.heard && says !== app.behind)
    app.wrongBehind = `the feed says behind: ${says}, the Host's reads say ${app.behind}`;

  // Reads asked during the step that just ran came from the subscription open now.
  while (app.leadAskedBy.length < app.host.leadReads.length)
    app.leadAskedBy.push(app.asker ?? app.subscription);
  app.asker = null;
  const newer = app.landable.filter((i) => lead !== null && i > lead);

  return {
    unmounted: app.unmounted !== null,
    pendingStatus: app.host.statusReads.flatMap((r, i) => (r.answered ? [] : [i])),
    pendingLeads: app.host.leadReads.flatMap((r, i) => (r.answered ? [] : [i])),
    otherShown: app.otherShown,
    staleShown: app.staleShown,
    wrongBehind: app.wrongBehind,
    stuck: app.stuck,
    reading: inFlight(app),
    stalePending: app.stale !== null,
    changedAfterUnmount: app.changedAfterUnmount,
    lead,
    newestLead: newer.length === 0 ? lead : Math.max(...newer),
  };
};

const watchHost = host<App, Act, null, Snap>({
  open,
  act: async (app, a) => {
    run(app, a);
    await settle();

    if (a.op === "retry" && app.unmounted === null && app.behind && !inFlight(app))
      app.stuck = true;

    // The burst's re-read, so each snapshot's status read is asked within the step.
    if (a.op === "snapshot") {
      app.host.fire();
      await settle();
    }

    return null;
  },
  observe,
  close: (app) => {
    app.stale?.();
    app.close?.();
  },
});

export default test<Act, undefined, { watch: typeof watchHost }>({
  id: "mobile-constellation-watch",
  maxSteps: 12,
  hosts: { watch: watchHost },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.watch;

    const list = [
      ...s.pendingStatus.map((index) => choice<Act>({ op: "status", index }, 3)),
      ...s.pendingLeads.map((index) => choice<Act>({ op: "lead", index }, 3)),
    ];

    if (s.unmounted) return list;
    list.push(choice<Act>({ op: "snapshot" }, 3));
    list.push(choice<Act>({ op: "retry" }, 2));

    if (s.reading) list.push(choice<Act>({ op: "expire" }, 3));
    list.push(choice<Act>({ op: "reconnect", overlap: false }));
    list.push(choice<Act>({ op: "reconnect", overlap: true }));
    list.push(choice<Act>({ op: "open", opened: "A" }));
    list.push(choice<Act>({ op: "open", opened: "B" }));
    list.push(choice<Act>({ op: "unmount" }));

    if (s.stalePending) list.push(choice<Act>({ op: "cleanup" }));

    return list;
  },
  act(w, a) {
    w.hosts.watch.send(a);
  },
  check(w) {
    const s = w.snapshots.watch;

    assert(
      !s.changedAfterUnmount,
      "unmounted-sets-nothing",
      "a reply after unmount moved the watch"
    );
    assert(s.otherShown === null, "only-the-open-constellation-shows", s.otherShown ?? "");
    assert(s.staleShown === null, "closed-subscription-never-lands", s.staleShown ?? "");
    assert(s.wrongBehind === null, "delayed-means-unanswered", s.wrongBehind ?? "");
    assert(!s.stuck, "behind-keeps-retrying", "a retry asked the Host nothing");
    assert(
      s.lead === s.newestLead,
      "older-lead-never-replaces-newer",
      `lead${s.lead} after lead${s.newestLead}`
    );
  },
});
