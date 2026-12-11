import { describe, expect, test } from "bun:test";
import { DEFAULT_PRODUCT_TELEMETRY_SETTINGS } from "@polaris/protocol";
import { walkMachine } from "@polaris/view-state/testing";
import type { SettingAccess } from "./model.ts";
import {
  type SettingEvent,
  settingMachine,
  type SettingSnapshot,
  settingViewOf,
} from "./settingMachine.ts";

const READY: SettingAccess = {
  kind: "ready",
  hosts: [
    {
      hostId: "a",
      setting: DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
      tiers: { usageMetrics: true, crashReports: true, cpuProfiles: false },
    },
  ],
};

const OFF = { type: "act", action: { kind: "tier", tier: "crashReports", on: false } } as const;

const ON = { type: "act", action: { kind: "tier", tier: "usageMetrics", on: true } } as const;

/** Every event, with the read answers for the current ticket and the one before it. */
const eventsIn = ({ context }: SettingSnapshot): ReadonlyArray<SettingEvent> => {
  if (context.ticket >= 4) return [];

  const answers = [context.ticket, context.ticket - 1].flatMap((ticket) =>
    [READY, { kind: "no-host" } as const].map((access): SettingEvent => ({
      type: "readDone",
      ticket,
      access,
      statuses: {},
    }))
  );

  return [
    { type: "follow", key: "" },
    { type: "follow", key: "a:1" },
    ...answers,
    ...(context.queue.length >= 2 ? [] : [OFF, ON]),
    { type: "written", ok: true },
    { type: "written", ok: false },
    { type: "retry" },
  ];
};

const walk = walkMachine(settingMachine, { events: [], eventsIn });

const emits = (
  actions: ReadonlyArray<{ readonly kind: string; readonly type: string }>,
  type: "read" | "write"
) => actions.some((a) => a.kind === "emit" && a.type === type);

describe("the Product telemetry setting (19-7)", () => {
  test("a choice is written only when no other is on its way (traced: two quick flips)", () => {
    const overlapping = walk.edges.filter(
      (e) => emits(e.actions, "write") && e.event.type === "act" && e.state.context.queue.length > 0
    );

    expect(walk.edges.some((e) => e.event.type === "act" && e.state.context.queue.length > 0)).toBe(
      true
    );
    expect(overlapping).toEqual([]);
  });

  test("a read that a write overtook never lands", () => {
    const landed = walk.edges.filter(
      (e) =>
        e.event.type === "readDone" &&
        e.event.ticket !== e.state.context.ticket &&
        e.nextState.context.read !== e.state.context.read
    );

    expect(landed).toEqual([]);
  });

  test("no read is asked for while a write is on its way, and one follows the last write", () => {
    for (const e of walk.edges) {
      const writing = e.nextState.context.queue.length > 0;

      if (writing) expect(emits(e.actions, "read")).toBe(false);

      if (e.event.type === "written" && e.state.context.queue.length === 1)
        expect(emits(e.actions, "read")).toBe(true);
    }
  });

  test("once settled, Try again and a change of Hosts each ask for a read, and nothing else does", () => {
    const settled = walk.edges.filter((e) => e.state.value === "settled" && e.event.type !== "act");

    expect(settled.some((e) => e.event.type === "retry")).toBe(true);

    for (const e of settled) {
      const asks =
        e.event.type === "retry" ||
        (e.event.type === "follow" && e.event.key !== e.state.context.key);

      expect({ event: e.event, read: emits(e.actions, "read") }).toEqual({
        event: e.event,
        read: asks,
      });
    }
  });

  test("a failed save shows exactly once the writes end, until the next choice or Try again", () => {
    for (const e of walk.edges) {
      const view = settingViewOf(e.nextState);

      if (view.saveFailed) expect(view.saving).toBe(false);

      // Try again shows only over a blocked read, never while a choice is being written.
      if (e.event.type === "act" || (e.event.type === "retry" && e.state.value === "settled"))
        expect(e.nextState.context.saveFailed).toBe(false);

      if (e.event.type === "written" && !e.event.ok && e.state.context.queue.length === 1)
        expect(view.saveFailed).toBe(true);
    }
  });

  test("Hosts connecting after a blocked read read as checking, not blocked", () => {
    const blocked = walk.edges.filter(
      (e) =>
        e.event.type === "follow" &&
        e.event.key !== e.state.context.key &&
        e.state.context.read.kind === "no-host"
    );

    expect(blocked.length).toBeGreaterThan(0);

    for (const e of blocked) expect(settingViewOf(e.nextState).access.kind).toBe("loading");
  });

  test("a choice not yet written shows at once on the switches", () => {
    const flipped = walk.edges.find(
      (e) => e.event === OFF && e.state.context.read.kind === "ready"
    );

    expect(flipped).toBeDefined();

    const access = flipped === undefined ? null : settingViewOf(flipped.nextState).access;

    expect(access?.kind === "ready" && access.hosts[0]?.tiers.crashReports).toBe(false);
  });
});
