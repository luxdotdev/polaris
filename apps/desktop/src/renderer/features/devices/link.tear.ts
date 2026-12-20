/**
 * Link a device's panel against its Host under interleavings (V-339): starts, Cancel, Retry and
 * leaving the page while `devices.startLink`, `finishLink` and `cancelLink` answer in any order.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { Result } from "../../../shared/api.ts";
import type { LinkOfferView, LinkResultView } from "../../../shared/linkedDevicesContract.ts";
import { createLink, heldLink, type LinkController, type OpenLink } from "./link.ts";

const EXPIRES = new Date(Date.now() + 300_000).toISOString();

interface Pending<A> {
  readonly linkId: string | null;
  readonly resolve: (answer: A) => void;
}

interface App {
  readonly link: LinkController;
  readonly starts: Array<Pending<Result<LinkOfferView>>>;
  readonly finishes: Array<Pending<Result<LinkResultView>>>;
  readonly cancels: Array<Pending<Result<void>>>;
  /** Links the Host opened that still work: not cancelled, not used. */
  readonly live: Set<string>;
  /** Links a cancel was sent for: the main process owns them from then (it retries to expiry). */
  readonly cancelSent: Set<string>;
  /** Links the user pressed Cancel on while the panel showed them. */
  readonly userCancelled: Set<string>;
  /** Links a phone used: the Host's wait answers with its device. */
  readonly used: Set<string>;
  /** Devices the page was told of (finish answered ok while the page stayed), and its reloads. */
  linkedShown: number;
  linkedCalls: number;
  nextLink: number;
}

type Act =
  | { readonly op: "start" }
  | { readonly op: "cancel" }
  | { readonly op: "retry" }
  | { readonly op: "dismiss" }
  | { readonly op: "leave" }
  | { readonly op: "redeem" }
  | { readonly op: "answerStart"; readonly index: number; readonly ok: boolean }
  | { readonly op: "answerFinish"; readonly index: number; readonly ok: boolean }
  | { readonly op: "answerCancel"; readonly index: number; readonly ok: boolean };

interface Snap {
  readonly panel: string;
  readonly left: boolean;
  readonly held: string | null;
  readonly live: ReadonlyArray<string>;
  readonly cancelSent: ReadonlyArray<string>;
  readonly userCancelled: ReadonlyArray<string>;
  readonly linkedShown: number;
  readonly linkedCalls: number;
  readonly starts: number;
  readonly finishes: number;
  readonly cancels: number;
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const refused = {
  ok: false as const,
  error: { code: "Unavailable", message: "host not connected" },
};

const offer = (linkId: string): LinkOfferView => ({
  hostKey: "studio",
  linkId,
  linkString: `polaris-link:v2:${linkId}`,
  expiresAt: EXPIRES,
  shareTo: [],
});

const answer = async <A>(queue: Array<Pending<A>>, index: number, value: (p: Pending<A>) => A) => {
  const [call] = queue.splice(index, 1);

  if (call === undefined) return;
  call.resolve(value(call));
  await settle();
};

const panel = host<App, Act, null, Snap>({
  open() {
    const daemon: Omit<App, "link"> = {
      starts: [],
      finishes: [],
      cancels: [],
      live: new Set(),
      cancelSent: new Set(),
      userCancelled: new Set(),
      used: new Set(),
      linkedShown: 0,
      linkedCalls: 0,
      nextLink: 0,
    };

    const link = createLink({
      startLink: () => new Promise((resolve) => daemon.starts.push({ linkId: null, resolve })),
      finishLink: (o) =>
        new Promise((resolve) => daemon.finishes.push({ linkId: o.linkId, resolve })),
      cancelLink: (l: OpenLink) => {
        daemon.cancelSent.add(l.linkId);

        return new Promise((resolve) => daemon.cancels.push({ linkId: l.linkId, resolve }));
      },
      linked: () => {
        daemon.linkedCalls += 1;
      },
    });

    return Object.assign(daemon, { link });
  },
  async act(app, a) {
    switch (a.op) {
      case "start":
      case "retry":
      case "leave":
        app.link.send({ type: a.op });
        break;
      case "dismiss":
        app.link.send({ type: "dismiss", now: 0 });
        break;
      case "redeem": {
        // A phone uses the oldest link that still works.
        const [id] = app.live;

        if (id !== undefined) {
          app.live.delete(id);
          app.used.add(id);
        }

        break;
      }

      case "cancel": {
        const held = heldLink(app.link.get().panel);

        if (app.link.get().panel.kind === "waiting" && held !== null)
          app.userCancelled.add(held.linkId);
        app.link.send({ type: "cancel" });
        break;
      }

      case "answerStart":
        await answer(app.starts, a.index, (): Result<LinkOfferView> => {
          if (!a.ok) return refused;
          const linkId = `link-${++app.nextLink}`;
          app.live.add(linkId);

          return { ok: true, value: offer(linkId) };
        });
        break;
      case "answerFinish":
        await answer(app.finishes, a.index, (call): Result<LinkResultView> => {
          const id = call.linkId ?? "";

          // The Host answers a device only for a link a phone used, cancelled after or not.
          if (!a.ok || !app.used.has(id)) return refused;
          app.used.delete(id);

          if (!app.link.get().left) app.linkedShown += 1;

          // SAFETY: the panel reads only `ok` of a finished link.
          return { ok: true, value: {} as LinkResultView };
        });
        break;
      case "answerCancel":
        await answer(app.cancels, a.index, (call): Result<void> => {
          if (!a.ok) return refused;
          app.live.delete(call.linkId ?? "");

          return { ok: true, value: undefined };
        });
        break;
    }

    return null;
  },
  observe: (app) => {
    const state = app.link.get();

    return {
      panel: state.panel.kind,
      left: state.left,
      held: heldLink(state.panel)?.linkId ?? null,
      live: [...app.live].toSorted(),
      cancelSent: [...app.cancelSent].toSorted(),
      userCancelled: [...app.userCancelled].toSorted(),
      linkedShown: app.linkedShown,
      linkedCalls: app.linkedCalls,
      starts: app.starts.length,
      finishes: app.finishes.length,
      cancels: app.cancels.length,
    };
  },
  async close(app) {
    for (const call of app.starts.splice(0)) call.resolve(refused);

    for (const call of app.finishes.splice(0)) call.resolve(refused);

    for (const call of app.cancels.splice(0)) call.resolve(refused);
    await settle();
  },
});

const answers = (op: "answerStart" | "answerFinish" | "answerCancel", count: number) =>
  Array.from({ length: count }, (_, index) => [
    choice<Act>({ op, index, ok: true }, 3),
    choice<Act>({ op, index, ok: false }, 2),
  ]).flat();

export default test<Act, Record<string, never>, { panel: typeof panel }>({
  id: "devices-link-cancel",
  maxSteps: 14,
  hosts: { panel },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.panel;

    return [
      choice<Act>({ op: "start" }, 3),
      choice<Act>({ op: "cancel" }, 3),
      choice<Act>({ op: "retry" }, 2),
      choice<Act>({ op: "dismiss" }, 1),
      choice<Act>({ op: "leave" }, 1),
      choice<Act>({ op: "redeem" }, 2),
      ...answers("answerStart", snap.starts),
      ...answers("answerFinish", snap.finishes),
      ...answers("answerCancel", snap.cancels),
    ];
  },
  act(w, a) {
    w.hosts.panel.send(a);
  },
  check(w) {
    const snap = w.snapshots.panel;

    const shownOrOwned = snap.live.filter(
      (id) => snap.held !== id && !snap.cancelSent.includes(id)
    );

    expect(shownOrOwned, "every-live-link-is-shown-or-being-cancelled").toEqual([]);

    const dropped = snap.left
      ? []
      : snap.userCancelled.filter((id) => snap.live.includes(id) && snap.held !== id);

    expect(dropped, "a-cancelled-link-that-still-works-never-reads-as-closed").toEqual([]);

    const reshown =
      snap.panel === "waiting" ? snap.userCancelled.filter((id) => id === snap.held) : [];

    expect(reshown, "a-cancelled-link-is-never-shown-again").toEqual([]);

    expect(snap.linkedCalls, "a-device-linked-while-the-page-is-open-is-never-unseen").toEqual(
      snap.linkedShown
    );
  },
});
