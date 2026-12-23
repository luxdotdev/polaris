/** The Vulnerabilities IPC (ADR 0146): user copy for agent-facing refusals, and books gated on their capability. */
import { expect, test } from "bun:test";
import type { HostConnection, LiveSession } from "@polaris/client";
import {
  type Capability,
  CommandId,
  VULNERABILITIES_CAPABILITY,
  VulnerabilityBookKey,
  VulnerabilityCheckout,
  VulnerabilityId,
  VulnerabilityRefused,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Layer, Stream, SubscriptionRef } from "effect";
import type { HostView, IpcError } from "../../shared/api.ts";
import { HostDirectory } from "../hosts.ts";
import {
  toVulnerabilitiesIpcError,
  vulnerabilitiesHandlers,
  vulnerabilitiesOpeners,
} from "./vulnerabilities.ts";

/** Refusals as the Daemon words them for agents (apps/daemon/src/vulnerabilities). */
const DAEMON_REFUSALS = [
  new VulnerabilityRefused({
    code: "E-CHECKOUT-UNKNOWN",
    message: "Worktree wt-3f9a2c (generation 1) is not a Vulnerability book of this Workspace",
    fix: "Call vulnerabilities.books to list the books and Loops available in this Workspace.",
  }),
  new VulnerabilityRefused({
    code: "E-CURSOR",
    message: 'Invalid books cursor "b:x"',
    fix: "Pass the `next` cursor returned by the previous vulnerabilities.books call, or omit cursor to start from page 1.",
  }),
  new VulnerabilityRefused({
    code: "E-OTHER-CHECKOUT",
    message: "V-12 is in the book of Worktree wt-3f9a2c",
    fix: "Pass the record's own book.",
  }),
  new VulnerabilityRefused({
    code: "E-WRITE-UNAVAILABLE",
    message: "The change could not be applied. Nothing was recorded",
    fix: "Call vulnerabilities for the current view, or wait for the review to settle.",
  }),
];

test("a refusal written for agents reads as user copy: no Worktree id, RPC or tool name", () => {
  for (const refusal of DAEMON_REFUSALS) {
    const error = toVulnerabilitiesIpcError(refusal);
    const text = `${error.message} ${error.fix ?? ""}`;

    expect(error.code).toBe(refusal.code);
    expect(text).not.toMatch(/wt-|vulnerabilities\.|vulnerabilities for|cursor|Call /);
  }

  expect(toVulnerabilitiesIpcError(DAEMON_REFUSALS[0]!)).toEqual({
    code: "E-CHECKOUT-UNKNOWN",
    message: "That checkout is no longer in this workspace",
    fix: "Pick another checkout, or show all checkouts.",
  });
});

/** A Host whose Daemon serves `capabilities`; every RPC it receives is recorded. */
const hostWith = (capabilities: ReadonlyArray<Capability>) => {
  const sent: string[] = [];

  const answer = (tag: string) => () => {
    sent.push(tag);

    return Effect.succeed(null);
  };

  const session: Partial<LiveSession> = {
    capabilities: [...capabilities],
    // SAFETY: the handlers call only these three RPCs on the session's client.
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- RPC generics are unused by this partial fixture.
    client: {
      "vulnerabilities.dismiss": answer("dismiss"),
      "vulnerabilities.reopen": answer("reopen"),
      "vulnerabilities.watch": () => Stream.fromEffect(answer("watch")()),
    } as unknown as LiveSession["client"],
  };

  // SAFETY: the handlers read only `session` from the connection.
  const connection: Partial<HostConnection> = { session: Effect.succeed(session as LiveSession) };

  const layer = Layer.effect(
    HostDirectory,
    Effect.map(SubscriptionRef.make<ReadonlyArray<HostView>>([]), (views) =>
      HostDirectory.of({
        views,
        entry: () => undefined,
        // SAFETY: the handlers read only `session` from this partial connection.
        connection: () => Effect.succeed(connection as HostConnection),
        add: () => Effect.void,
        remove: () => Effect.void,
      })
    )
  );

  const run = <A>(effect: Effect.Effect<A, IpcError, HostDirectory>) =>
    Effect.runPromise(
      effect.pipe(
        Effect.match({ onFailure: (e) => e.code, onSuccess: () => "ok" }),
        Effect.provide(layer)
      )
    );

  return { sent, run };
};

const WHERE = {
  hostKey: "h",
  workspaceId: WorkspaceId.make("w-parcelbox"),
  commandId: CommandId.make("c-1"),
};

const AT = { hostKey: WHERE.hostKey, workspaceId: WHERE.workspaceId };

const DISMISS = {
  ...WHERE,
  vulnerabilityId: VulnerabilityId.make("V-12"),
  reason: "wont-fix",
  note: null,
} as const;

const BOOK = VulnerabilityBookKey.cases.Workspace.make({});

test("a daemon without books never receives a checkout or a book; without them it still does", async () => {
  const host = hostWith([VULNERABILITIES_CAPABILITY]);

  expect(
    await host.run(vulnerabilitiesHandlers["vulnerabilities.dismiss"]({ ...DISMISS, book: BOOK }))
  ).toBe("Unsupported");
  expect(
    await host.run(
      vulnerabilitiesHandlers["vulnerabilities.reopen"]({
        ...WHERE,
        vulnerabilityId: DISMISS.vulnerabilityId,
        book: BOOK,
      })
    )
  ).toBe("Unsupported");
  expect(host.sent).toEqual([]);

  expect(await host.run(vulnerabilitiesHandlers["vulnerabilities.dismiss"](DISMISS))).toBe("ok");
  expect(host.sent).toEqual(["dismiss"]);
});

test("a watch with a selector needs books, on the same gate", async () => {
  const host = hostWith([VULNERABILITIES_CAPABILITY]);

  const watch = (checkout?: VulnerabilityCheckout) =>
    host.run(
      Stream.runDrain(
        vulnerabilitiesOpeners["vulnerabilities.watch"](
          checkout === undefined ? AT : { ...AT, checkout }
        )
      )
    );

  expect(await watch(VulnerabilityCheckout.cases.All.make({}))).toBe("Unsupported");
  expect(host.sent).toEqual([]);

  expect(await watch()).toBe("ok");
  expect(host.sent).toEqual(["watch"]);
});
