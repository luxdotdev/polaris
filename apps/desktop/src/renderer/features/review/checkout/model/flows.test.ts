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
      { type: "start", hostKey: "h1", host: "Linux VM" },
      { type: "located", path: "/home/h1/code/atlas" },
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

  test("a clone looking for its folder or running is never started twice or forgotten mid-git", () => {
    const busy = walk.edges.filter(
      (e) => e.state.value === "locating" || e.state.value === "cloning"
    );

    for (const edge of busy) {
      if (edge.event.type === "start") expect(edge.nextState).toBe(edge.state);

      if (edge.event.type === "held" && edge.state.value === "cloning") {
        expect(edge.nextState.value).toBe("cloning");
      }
    }
  });

  test("a folder a Workspace already holds is never registered again", () => {
    const exits = walk.edges.filter(
      (e) => e.state.value === "cloning" && e.event.type === "exited" && e.event.code === 0
    );

    expect(exits.some((e) => e.state.context.held)).toBe(true);

    for (const edge of exits) {
      expect(edge.nextState.value).toBe(edge.state.context.held ? "idle" : "registering");
    }
  });

  test("once a Workspace holds the repository, a clone that isn't running git is forgotten", () => {
    for (const edge of walk.edges.filter((e) => e.event.type === "held")) {
      expect(edge.nextState.value).toBe(edge.state.value === "cloning" ? "cloning" : "idle");
    }
  });
});

describe("what follows an update (08-7)", () => {
  const SINCE = { state: "stale", head: "h0", during: null, updatedAt: "t0" } as const;

  const SEEN = (["fetching", "ready", "stale", "blocked", "removing"] as const).flatMap((state) =>
    (["t0", "t1"] as const).flatMap((updatedAt) =>
      ["h0", "h1"].map((head) => ({
        type: "seen" as const,
        state,
        head,
        during: state === "blocked" ? "update" : null,
        updatedAt,
      }))
    )
  );

  const walk = walkMachine(followUpMachine, {
    events: [
      { type: "begin", after: { kind: "remove" }, since: SINCE, token: 1 },
      { type: "begin", after: { kind: "restart", command: "bun dev" }, since: SINCE, token: 2 },
      { type: "sent", ok: true, token: 1 },
      { type: "sent", ok: false, token: 1 },
      { type: "sent", ok: true, token: 2 },
      { type: "sent", ok: false, token: 2 },
      ...SEEN,
    ],
  });

  /** A fold that shows the update ran: ready, or stale at a new head or after fetching. */
  const ran = (seen: (typeof SEEN)[number] | null, fetched: boolean) =>
    seen !== null &&
    seen.updatedAt === "t1" &&
    (seen.state === "ready" || (seen.state === "stale" && (seen.head === "h1" || fetched)));

  test("it acts only on a fold showing the Host ran the update, never a bumped stale one", () => {
    const bumped = walk.edges.filter(
      (e) =>
        e.state.value === "waiting" &&
        !e.state.context.fetched &&
        e.event.type === "seen" &&
        e.event.state === "stale" &&
        e.event.head === "h0" &&
        e.event.updatedAt === "t1"
    );

    expect(bumped.length).toBeGreaterThan(0);

    for (const edge of walk.edges) {
      if (edge.event.type !== "seen") continue;
      const acted = emitted(edge.actions).length > 0;

      expect(acted).toBe(
        edge.state.value === "waiting" && ran(edge.event, edge.state.context.fetched)
      );
    }
  });

  test("a fold that arrives before the command's reply is acted on once the reply is ok", () => {
    const replies = walk.edges.filter(
      (e) =>
        e.state.value === "sending" &&
        e.event.type === "sent" &&
        e.event.ok &&
        e.event.token === e.state.context.token
    );

    expect(replies.some((e) => e.state.context.seen !== null)).toBe(true);

    for (const edge of replies) {
      const { seen, fetched } = edge.state.context;

      expect(emitted(edge.actions).length > 0).toBe(ran(seen, fetched));
    }
  });

  test("an older update's reply changes nothing, whatever it says", () => {
    const older = walk.edges.filter(
      (e) => e.event.type === "sent" && e.event.token !== e.state.context.token
    );

    expect(older.some((e) => e.state.value === "sending")).toBe(true);

    for (const edge of older) {
      expect(emitted(edge.actions)).toEqual([]);
      expect(edge.nextState.value).toBe(edge.state.value);
      expect(edge.nextState.context).toEqual(edge.state.context);
    }
  });

  test("a removal never runs on a failed send; a stopped run starts again", () => {
    const failed = walk.edges.filter(
      (e) =>
        e.state.value === "sending" &&
        e.event.type === "sent" &&
        !e.event.ok &&
        e.event.token === e.state.context.token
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
