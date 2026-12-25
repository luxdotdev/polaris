import { expect, test } from "bun:test";
import type { HostConnection, LiveSession } from "@polaris/client";
import {
  ConstellationFinding,
  ConstellationRejected,
  GitError,
  HarnessSelection,
  type SettingsChangeInput,
} from "@polaris/protocol";
import { Effect, Layer, SubscriptionRef } from "effect";
import type { HostView } from "../../shared/api.ts";
import { HostDirectory } from "../hosts.ts";
import { constellationError, constellationHandlers } from "./constellation.ts";

test("a refusal's findings become one line each, '<message>. <fix>', and travel by code", () => {
  const error = new ConstellationRejected({
    findings: [
      new ConstellationFinding({
        code: "E-REVISION",
        message: "B1 changed since you looked.",
        fix: "Review it again at revision 4",
      }),
      new ConstellationFinding({ code: "E-SETTLED", message: "A2 is settled", fix: "Leave it" }),
    ],
    graph: null,
    revision: 4,
  });

  expect(constellationError(error)).toEqual({
    code: "ConstellationRejected",
    message: "B1 changed since you looked. Review it again at revision 4\nA2 is settled. Leave it",
    findings: [
      {
        code: "E-REVISION",
        message: "B1 changed since you looked.",
        fix: "Review it again at revision 4",
      },
      { code: "E-SETTLED", message: "A2 is settled", fix: "Leave it" },
    ],
  });
  expect(constellationError(new GitError({ cwd: "/x", message: "gone" }))).toEqual({
    code: "GitError",
    message: "gone",
  });
});

type SettingsChange = typeof SettingsChangeInput.Type;

test("a changed default reaches the Daemon as that one Host Setting (ENG-1724)", async () => {
  const sent: SettingsChange[] = [];

  // SAFETY: this fake implements only the RPC the handler under test calls.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- fixture does not construct an RPC transport
  const live = {
    client: { "settings.set": (input: SettingsChange) => Effect.sync(() => sent.push(input)) },
  } as unknown as LiveSession;

  const connection: Partial<HostConnection> = { session: Effect.succeed(live) };

  const directory = Layer.effect(
    HostDirectory,
    Effect.map(SubscriptionRef.make<ReadonlyArray<HostView>>([]), (views) =>
      HostDirectory.of({
        views,
        entry: () => undefined,
        // SAFETY: the handler uses only `session` on the connection.
        connection: () => Effect.succeed(connection as HostConnection),
        add: () => Effect.void,
        remove: () => Effect.void,
      })
    )
  );

  const change = constellationHandlers["constellation.defaults.change"];
  const value = HarnessSelection.make({ harness: "fx", serviceTier: "priority" });

  await Effect.runPromise(
    Effect.all([
      change({ hostKey: "studio", change: { key: "ui", value } }),
      change({ hostKey: "studio", change: { key: "defaults", value: null } }),
      change({ hostKey: "studio", change: { key: "navigator", value: false } }),
      change({ hostKey: "studio", change: { key: "navigatorLead", value } }),
    ]).pipe(Effect.provide(directory))
  );

  expect(sent).toEqual([
    {
      key: "constellation.ui",
      scope: "host",
      value: { harness: "fx", serviceTier: "priority" },
    },
    { key: "constellation.defaults", scope: "host", value: null },
    { key: "constellation.navigator", scope: "host", value: false },
    {
      key: "constellation.navigatorLead",
      scope: "host",
      value: { harness: "fx", serviceTier: "priority" },
    },
  ]);
});
