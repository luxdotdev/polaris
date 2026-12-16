import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { NextRequest, NextResponse } from "next/server";
import { checkedRequest, currentSignIn, type RequestAuth } from "../src/auth/signIn.ts";
import { handle } from "./handler.ts";
import {
  account,
  generation,
  handleCookie,
  scopeOf,
  sessionOf,
  setTokens,
  stage,
} from "./session.ts";

// The callback and the delivery of an already-issued response are outside either tab's lock.
type Act =
  | "sign-in"
  | "sign-out"
  | "refresh-left"
  | "refresh-right"
  | "deliver-left"
  | "deliver-right";

const app = "https://app.example.test";

const config = {
  app,
  issuer: "https://issuer.example.test",
  secret: "synthetic",
  fetch: async (): Promise<Response> => {
    throw new Error("Unexpected upstream call");
  },
};

const tokens = (id: number, revision: number) => ({
  access_token: `access-${id}-${revision}`,
  refresh_token: `refresh-${id}-${revision}`,
  id_token: `id-${id}`,
  expires_in: 900,
});

const make = () => {
  const jar = new Map<string, string>();
  let next = 0;
  let active: number | null = null;
  let staleResult = false;
  let staleWrite = false;
  const pending = new Map<string, () => Promise<void>>();

  const receive = (response: NextResponse) => {
    for (const cookie of response.cookies.getAll()) {
      if (cookie.maxAge === 0) jar.delete(cookie.name);
      else jar.set(cookie.name, cookie.value);
    }

    return response;
  };

  const request = (body = {}) =>
    new NextRequest(`${app}/api/auth/session`, {
      method: "POST",
      headers: {
        origin: app,
        "content-type": "application/json",
        cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
      },
      body: JSON.stringify(body),
    });

  const signIn = () => {
    active = ++next;
    const nonce = `login-${active}`;
    const person = `person-${active % 2}`;
    jar.set(generation, nonce);
    jar.set(account, person);
    jar.set(handleCookie, person);
    const response = new NextResponse();
    setTokens(response, scopeOf(nonce, person, person), tokens(active, 0));
    receive(response);
  };

  const refresh = async (tab: string) => {
    const original = active;
    const session = sessionOf(request());

    if (original === null || !session || pending.has(tab)) return;
    const delivery = Promise.withResolvers<Response>();

    const send: RequestAuth = async (path, body) => {
      if (path === "hosts") return delivery.promise;
      const response = await handle(config, request(body));

      if (active !== original && response.headers.has("set-cookie")) staleWrite = true;

      return receive(response);
    };

    const scope = await currentSignIn(send);

    if (!scope) throw new Error("Missing sign-in");
    const result = checkedRequest(send, scope)("hosts");
    pending.set(tab, async () => {
      const response = stage(
        config,
        session,
        NextResponse.json({ host: original }),
        tokens(original, 1),
        false
      );

      if (active !== original && response.headers.has("set-cookie")) staleWrite = true;
      delivery.resolve(receive(response));
      const answer = await result;

      if (active !== original && answer.ok) staleResult = true;
    });
  };

  const observe = () => {
    const current = sessionOf(request());
    const live = active === null ? !current : current?.refresh.startsWith(`refresh-${active}-`);

    return { staleResult, staleWrite, live };
  };

  const act = async (action: Act) => {
    const tab = action.endsWith("left") ? "left" : "right";

    if (action === "sign-in") signIn();

    if (action === "sign-out") {
      active = null;
      jar.clear();
    }

    if (action.startsWith("refresh")) await refresh(tab);

    if (action.startsWith("deliver")) {
      await pending.get(tab)?.();
      pending.delete(tab);
    }

    return observe();
  };

  signIn();

  return { act, observe };
};

type Harness = ReturnType<typeof make>;

type Snap = ReturnType<Harness["observe"]>;

const browser = host<Harness, Act, Snap, Snap>({
  open: make,
  act: (h, a) => h.act(a),
  observe: (h) => h.observe(),
});

export default test<Act, undefined, { browser: typeof browser }>({
  id: "web-app-rotation",
  maxSteps: 14,
  hosts: { browser },
  choices: (): Choice<Act>[] => [
    choice<Act>("sign-in", 3),
    choice<Act>("sign-out", 1),
    choice<Act>("refresh-left", 2),
    choice<Act>("refresh-right", 2),
    choice<Act>("deliver-left", 2),
    choice<Act>("deliver-right", 2),
  ],
  act(w, a) {
    w.hosts.browser.send(a);
  },
  check(w) {
    assert(
      !w.snapshots.browser.staleResult,
      "drop-old-directory",
      "A tab accepted another sign-in's Hosts"
    );
    assert(!w.snapshots.browser.staleWrite, "no-stale-cookie", "A stale rotation wrote cookies");
    assert(
      w.snapshots.browser.live,
      "current-sign-in",
      "The browser lost or replaced its active sign-in"
    );
  },
});
