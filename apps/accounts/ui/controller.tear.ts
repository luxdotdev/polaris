/**
 * Account Settings' controller under interleavings: revokes and Sign out everywhere else started
 * in any order, the server answering each request at one step and the answer reaching the page
 * at a later one, in any order. A read that reaches the page late must never bring back a row
 * whose revoke the page already heard succeed, and a row never has two revokes in flight.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { Authenticator } from "./ceremony.ts";
import { createController, type Controller } from "./controller.ts";
import { fakeApi } from "./fake.testing.ts";
import { Page } from "./route.ts";
import { Load } from "./state.ts";

const KEYS = ["sign-in:si-desktop", "sign-in:si-mobile", "sign-in:si-firefox", "others"] as const;

type Key = (typeof KEYS)[number];

interface Call {
  readonly id: number;
  readonly method: string;
  readonly path: string;
  /** The server's answer, fixed when it handled the request; null until then. */
  answer: Response | null;
  readonly deliver: (response: Response) => void;
}

interface App {
  readonly controller: Controller;
  readonly server: (request: Request) => Promise<Response>;
  readonly calls: Call[];
}

type Act =
  | { readonly op: "run"; readonly key: Key }
  | { readonly op: "serve"; readonly id: number }
  | { readonly op: "deliver"; readonly id: number };

type Reply =
  | {
      readonly kind: "delivered";
      readonly method: string;
      readonly path: string;
      readonly status: number;
    }
  | { readonly kind: "other" };

interface Snap {
  /** The sign-ins the page shows, or null while it shows no account. */
  readonly shown: ReadonlyArray<string> | null;
  readonly calls: ReadonlyArray<{
    readonly id: number;
    readonly method: string;
    readonly path: string;
    readonly served: boolean;
  }>;
}

const never: Authenticator = {
  create: () => Promise.reject(new DOMException("no", "NotAllowedError")),
  get: () => Promise.reject(new DOMException("no", "NotAllowedError")),
};

/** Lets the controller run to its next request or settle: a few turns of the event loop. */
const flush = async () => {
  for (let turn = 0; turn < 4; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const controllerHost = host<App, Act, Reply, Snap>({
  open: async () => {
    const calls: Call[] = [];
    let nextCall = 0;

    const controller = createController({
      fetch: (path, init) =>
        new Promise<Response>((deliver) => {
          calls.push({
            id: ++nextCall,
            method: init?.method ?? "GET",
            path,
            answer: null,
            deliver,
          });
        }),
      authenticator: never,
      page: Page.Settings({ page: "sign-ins" }),
      deviceName: "Safari, macOS",
      navigate: () => undefined,
      changed: () => undefined,
    });

    void controller.start();
    await flush();

    return { controller, server: fakeApi("full"), calls };
  },
  async act(app, a) {
    if (a.op === "run") {
      void app.controller.run(a.key);
      await flush();

      return { kind: "other" };
    }

    const index = app.calls.findIndex((c) => c.id === a.id);
    const call = app.calls[index];

    if (call === undefined) return { kind: "other" };

    if (a.op === "serve") {
      if (call.answer === null) {
        call.answer = await app.server(
          new Request(`https://auth.example${call.path}`, { method: call.method })
        );
      }

      return { kind: "other" };
    }

    if (call.answer === null) return { kind: "other" };
    app.calls.splice(index, 1);
    call.deliver(call.answer);
    await flush();

    return { kind: "delivered", method: call.method, path: call.path, status: call.answer.status };
  },
  observe: (app) => {
    const { load } = app.controller.view().state;

    return {
      shown: Load.$is("Ready")(load) ? load.account.signIns.map((signIn) => signIn.id) : null,
      calls: app.calls.map((c) => ({
        id: c.id,
        method: c.method,
        path: c.path,
        served: c.answer !== null,
      })),
    };
  },
  async close(app) {
    for (const call of app.calls.splice(0)) call.deliver(new Response(null, { status: 503 }));
    await flush();
  },
});

interface State {
  /** Sign-ins whose revoke the page heard succeed: never shown again. */
  heard: Record<string, true>;
}

const idOf = (path: string) => decodeURIComponent(path.split("/").pop() ?? "");

export default test<Act, State, { page: typeof controllerHost }>({
  id: "accounts-settings-controller",
  maxSteps: 16,
  concurrency: 2,
  hosts: { page: controllerHost },
  state: () => ({ heard: {} }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page;
    const out: Choice<Act>[] = KEYS.map((key) => choice<Act>({ op: "run", key }, 2));

    for (const call of snap.calls)
      out.push(
        choice<Act>(call.served ? { op: "deliver", id: call.id } : { op: "serve", id: call.id }, 3)
      );

    return out;
  },
  act(w, a) {
    w.hosts.page.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: controllerHost.act only returns Reply values.
    const r = raw as Reply;

    if (r.kind !== "delivered" || r.status !== 204) return;

    if (r.method === "DELETE") w.state.heard[idOf(r.path)] = true;

    if (r.path.endsWith("/sign-out-others"))
      for (const id of ["si-desktop", "si-mobile", "si-firefox"]) w.state.heard[id] = true;
  },
  check(w) {
    const snap = w.snapshots.page;

    for (const id of snap.shown ?? [])
      expect(w.state.heard[id] === true, `a-revoked-row-stays-gone:${id}`).toEqual(false);

    for (const key of KEYS) {
      const path =
        key === "others"
          ? "/v1/account/sign-ins/sign-out-others"
          : `/v1/account/sign-ins/${key.slice("sign-in:".length)}`;

      const running = snap.calls.filter((c) => c.path === path && c.method !== "GET").length;

      expect(running <= 1, `one-request-in-flight-per-row:${key}`).toEqual(true);
    }
  },
});
