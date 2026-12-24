/** Opening a logged Send or a Span in Requests: the latest open wins, whatever its session. */
import { Send, SendLookup, SessionId, TraceId } from "@polaris/protocol";
import { afterEach, expect, test } from "bun:test";
import { clearSendLogView } from "../model/sendLogView.ts";
import type { RequestsSessionKey } from "../model/session.ts";
import { clearRequestsView, requestsView } from "../model/store.ts";
import { fixtureRequestsApi } from "../preview/fixtureApi.ts";
import type { RequestsApi } from "./api.ts";
import { openLoggedSend, openSpanRequest } from "./openSend.ts";

const A = { hostKey: "studio", sessionId: SessionId.make("open-send-a") };

const B = { hostKey: "studio", sessionId: SessionId.make("open-send-b") };

afterEach(() => {
  for (const at of [A, B]) {
    clearRequestsView(at);
    clearSendLogView(at);
  }
});

const sendOf = (at: RequestsSessionKey) =>
  new Send({
    id: at.sessionId,
    checkout: "/code/ledger",
    requestRef: null,
    method: "GET",
    url: "http://localhost:4000/invoices",
    requestHeaders: [],
    status: 200,
    responseHeaders: [],
    responseTruncated: false,
    durationMs: 12,
    traceId: TraceId.make("4f1c9a2e4f1c9a2e4f1c9a2e4f1c9a2e"),
    startedAt: "2026-11-09T14:02:11.000Z",
    by: { kind: "user", sessionId: at.sessionId },
    outcome: "ok",
  });

/** A's lookup answers only when released; every other call is the fixture's. */
const slowForA = () => {
  const gate = Promise.withResolvers<void>();
  const base = fixtureRequestsApi({ sends: [sendOf(A), sendOf(B)] });

  const api: RequestsApi = {
    ...base,
    getSend: async (at, lookup) => {
      if (at.sessionId === A.sessionId) await gate.promise;

      return base.getSend(at, lookup);
    },
  };

  return { api, release: () => gate.resolve() };
};

const open = (api: RequestsApi, at: RequestsSessionKey) =>
  openLoggedSend(api, at, SendLookup.cases.ById.make({ id: at.sessionId }));

const SPAN = {
  kind: "server" as const,
  attributes: { "http.request.method": "GET", "url.path": "/invoices" },
};

test.each([
  ["another session's Send", (api: RequestsApi) => open(api, B)],
  ["another session's Span", (api: RequestsApi) => openSpanRequest(api, B, SPAN)],
] as const)("%s opened later supersedes a Send still looking", async (_name, later) => {
  const { api, release } = slowForA();
  const first = open(api, A);

  expect(await later(api)).toBe("opened");
  release();

  expect(await first).toBe("superseded");
  expect(requestsView(A).open).toBeNull();
  expect(requestsView(B).open).not.toBeNull();
});
