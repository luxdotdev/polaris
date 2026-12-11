import { walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { cloneMachine } from "./cloneFlow.ts";
import { FollowUpEffect, followUpMachine } from "./followUp.ts";

const isEmit = Schema.is(Schema.Struct({ event: FollowUpEffect }));

const emitted = (actions: ReadonlyArray<unknown>) =>
  actions.flatMap((a) => (isEmit(a) ? [a.event] : []));

describe("Clone on… (08-8)", () => {
  const walk = walkMachine(cloneMachine, {
    events: [
      { type: "start", hostKey: "h1", host: "Linux VM", path: "/home/h1/code/atlas" },
      { type: "unopened" },
      { type: "exited", code: 0 },
      { type: "exited", code: 128 },
      { type: "lost" },
      { type: "registered", ok: true },
      { type: "registered", ok: false },
      { type: "held" },
    ],
  });

  test("every way it can end short of a Workspace is failed, with what went wrong", () => {
    for (const edge of walk.edges) {
      if (edge.nextState.value === "failed") expect(edge.nextState.context.message).not.toBeNull();
    }

    const refused = walk.edges.find(
      (e) => e.state.value === "registering" && e.event.type === "registered" && !e.event.ok
    );

    expect(refused?.nextState.value).toBe("failed");
  });

  test("a clone still running is never forgotten or started twice", () => {
    for (const edge of walk.edges.filter((e) => e.state.value === "cloning")) {
      if (edge.event.type === "held" || edge.event.type === "start") {
        expect(edge.nextState).toBe(edge.state);
      }
    }
  });

  test("once a Workspace holds the repository, a finished or failed clone is forgotten", () => {
    for (const edge of walk.edges.filter((e) => e.event.type === "held")) {
      expect(edge.nextState.value).toBe(edge.state.value === "cloning" ? "cloning" : "idle");
    }
  });
});

describe("what follows an update (08-7)", () => {
  const SEEN = (["fetching", "ready", "stale", "blocked", "removing"] as const).flatMap((state) =>
    ["t0", "t1"].map((updatedAt) => ({ type: "seen" as const, state, updatedAt }))
  );

  const walk = walkMachine(followUpMachine, {
    events: [
      { type: "begin", after: { kind: "remove" }, since: "t0" },
      { type: "begin", after: { kind: "restart", command: "bun dev" }, since: "t0" },
      { type: "sent", ok: true },
      { type: "sent", ok: false },
      ...SEEN,
    ],
  });

  test("it acts only on a fold the Host made after the command, at rest", () => {
    for (const edge of walk.edges) {
      const effects = emitted(edge.actions);

      if (effects.length === 0 || edge.event.type === "sent") continue;

      expect(edge.event).toMatchObject({ type: "seen", updatedAt: "t1" });
      expect(["ready", "stale"]).toContain(edge.event.type === "seen" ? edge.event.state : "");
    }
  });

  test("a fold that arrives before the command's reply is acted on once the reply is ok", () => {
    const replies = walk.edges.filter(
      (e) => e.state.value === "sending" && e.event.type === "sent"
    );

    expect(replies.some((e) => e.state.context.seen !== null)).toBe(true);

    for (const edge of replies) {
      const early = edge.state.context.seen;
      const effects = emitted(edge.actions);
      const ok = edge.event.type === "sent" && edge.event.ok;

      const settled =
        early !== null && early.updatedAt !== "t0" && ["ready", "stale"].includes(early.state);

      if (ok) expect(effects.length > 0).toBe(settled);
    }
  });

  test("a removal never runs on a failed send; a stopped run starts again", () => {
    const failed = walk.edges.filter(
      (e) => e.state.value === "sending" && e.event.type === "sent" && !e.event.ok
    );

    expect(failed.length).toBeGreaterThan(0);

    for (const edge of failed) {
      expect(emitted(edge.actions)).toEqual(
        edge.state.context.after?.kind === "restart"
          ? [{ type: "restart", command: "bun dev" }]
          : []
      );
      expect(edge.nextState.value).toBe("idle");
    }
  });

  test("each effect is emitted once, then it is idle", () => {
    for (const edge of walk.edges) {
      if (emitted(edge.actions).length > 0) {
        expect(emitted(edge.actions)).toHaveLength(1);
        expect(edge.nextState.value).toBe("idle");
      }
    }
  });
});
