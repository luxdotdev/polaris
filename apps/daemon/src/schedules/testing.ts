/**
 * In-memory `Schedules` and `ScheduleTimeReader` for other modules' tests: the contract's
 * shapes and refusals with no timer, no event log and no Grant policy (see the README).
 */
import {
  CommandId,
  Schedule,
  ScheduleAuthority,
  type ScheduleCreateInput,
  ScheduleFiringOutcome,
  ScheduleLimit,
  type ScheduleRule,
  ScheduleShortId,
  ScheduleTimeReading,
  type ScheduleTimeZone,
  ScheduleUnknown,
  type ScheduleTimeInvalid,
  type ScheduleTooOften,
  Sequence,
  SessionId,
  Starter,
  type Timestamp,
} from "@polaris/protocol";
import { Cron, Effect, Layer, Predicate } from "effect";
import type { Actor } from "../transport/actor.ts";
import { type ScheduleRef, Schedules } from "./service.ts";
import { ScheduleTimeReader } from "./timeReader.ts";

/** A fresh caller command id, as a Client mints one per change. */
export const command = (): CommandId => CommandId.make(crypto.randomUUID());

export const TEST_NOW: Timestamp = "2026-12-10T15:00:00.000Z";

/** The next time `rule` names after `now`: the instant itself, or the cron's next match in `zone`. */
export const nextFiring = (
  rule: ScheduleRule,
  zone: ScheduleTimeZone,
  now: Timestamp
): Timestamp =>
  Predicate.isTagged(rule, "Once")
    ? rule.at
    : Cron.next(Cron.parseUnsafe(rule.expression, zone), now).toISOString();

export interface SchedulesTestOptions {
  readonly now?: Timestamp;
  /** Active Schedules one agent session may hold before `ScheduleLimit`; the user is never counted. */
  readonly agentLimit?: number;
  /** Stands in for the time checks: a returned error refuses the create or change. */
  readonly refuse?: (
    input: Pick<ScheduleCreateInput, "rule" | "zone">
  ) => ScheduleTimeInvalid | ScheduleTooOften | undefined;
}

const creatorOf = (by: Actor) =>
  by.kind === "agentSession"
    ? {
        creator: Starter.cases.AgentSession.make({ sessionId: by.sessionId }),
        chain: [by.sessionId],
        authority: ScheduleAuthority.cases.Agent.make({
          grant: ["schedule"],
          held: "session",
          permissionMode: "supervised",
        }),
      }
    : {
        creator: Starter.cases.User.make({}),
        chain: [],
        authority: ScheduleAuthority.cases.User.make({}),
      };

/** The book holds plain fields, so an edit is a spread; a `Schedule` is made on the way out. */
type Fields = ConstructorParameters<typeof Schedule>[0];

const sees = (by: Actor, schedule: Fields) =>
  by.kind === "user" || (by.kind === "agentSession" && schedule.chain.includes(by.sessionId));

/** One book per layer: short ids count up from s1 and `sequence` rises with every change. */
export const schedulesTest = (options: SchedulesTestOptions = {}) =>
  Layer.sync(Schedules, () => {
    const now = options.now ?? TEST_NOW;
    const book = new Map<string, Fields>();
    let made = 0;
    let sequence = 0;

    const put = (schedule: Fields) => {
      book.set(schedule.id, schedule);
      sequence++;

      return new Schedule(schedule);
    };

    const find = (ref: ScheduleRef, by: Actor) => {
      const found = [...book.values()].find((s) => s.id === ref || s.shortId === ref);

      return found !== undefined && sees(by, found)
        ? Effect.succeed(found)
        : Effect.fail(new ScheduleUnknown({ id: ref }));
    };

    const heldBy = (by: Actor) =>
      [...book.values()].filter(
        (s) => s.state === "active" && by.kind === "agentSession" && s.chain.includes(by.sessionId)
      ).length;

    const limited = (by: Actor) =>
      options.agentLimit !== undefined && heldBy(by) >= options.agentLimit
        ? Effect.fail(new ScheduleLimit({ limit: options.agentLimit }))
        : Effect.void;

    const refused = (input: Pick<ScheduleCreateInput, "rule" | "zone">) => {
      const error = options.refuse?.(input);

      return error === undefined ? Effect.void : Effect.fail(error);
    };

    return Schedules.of({
      create: Effect.fnUntraced(function* (input, by) {
        const existing = book.get(input.scheduleId);

        if (existing !== undefined) return new Schedule(existing);
        yield* refused(input);
        yield* limited(by);
        made++;

        return put({
          id: input.scheduleId,
          shortId: ScheduleShortId.make(`s${made}`),
          workspaceId: input.workspaceId,
          message: input.message,
          rule: input.rule,
          zone: input.zone,
          graceSeconds:
            input.graceSeconds === undefined
              ? Predicate.isTagged(input.rule, "Once")
                ? null
                : 3600
              : input.graceSeconds,
          endsAt: input.endsAt ?? null,
          target: input.target,
          ...creatorOf(by),
          state: "active",
          pauseReason: null,
          nextFiringAt: nextFiring(input.rule, input.zone, now),
          lastFiring: null,
          consecutiveFailures: 0,
          createdAt: now,
        });
      }),
      change: Effect.fnUntraced(function* (ref, change, by) {
        const before = yield* find(ref, by);
        const rule = change.rule ?? before.rule;
        const zone = change.zone ?? before.zone;
        yield* refused({ rule, zone });

        return put({
          ...before,
          ...change,
          nextFiringAt: before.state === "active" ? nextFiring(rule, zone, now) : null,
        });
      }),
      pause: Effect.fnUntraced(function* (ref, by) {
        const before = yield* find(ref, by);

        return put({ ...before, state: "paused", pauseReason: "requested", nextFiringAt: null });
      }),
      resume: Effect.fnUntraced(function* (ref, by) {
        const before = yield* find(ref, by);

        if (before.state === "active") return new Schedule(before);
        yield* limited(by);

        return put({
          ...before,
          state: "active",
          pauseReason: null,
          consecutiveFailures: 0,
          nextFiringAt: nextFiring(before.rule, before.zone, now),
        });
      }),
      cancel: Effect.fnUntraced(function* (ref, by) {
        const before = yield* find(ref, by);
        book.delete(before.id);
        sequence++;
      }),
      runNow: Effect.fnUntraced(function* (ref, by) {
        const before = yield* find(ref, by);

        return put({
          ...before,
          lastFiring: {
            scheduledFor: now,
            at: now,
            manual: true,
            missed: 0,
            outcome: ScheduleFiringOutcome.cases.Fired.make({
              sessionId: Predicate.isTagged(before.target, "OwnSession")
                ? before.target.sessionId
                : SessionId.make(`fired-${before.shortId}`),
              turnId: null,
            }),
          },
        });
      }),
      list: ({ workspaceId }, by) =>
        Effect.sync(() => ({
          schedules: [...book.values()].flatMap((s) =>
            sees(by, s) && (workspaceId === undefined || s.workspaceId === workspaceId)
              ? [new Schedule(s)]
              : []
          ),
          sequence: Sequence.make(sequence),
        })),
    });
  });

/** Reads only the words listed (trimmed, any case) as the rule given; anything else is unreadable. */
export const scheduleTimeReaderTest = (
  readings: Readonly<Record<string, { readonly rule: ScheduleRule; readonly reading: string }>>
) =>
  Layer.succeed(
    ScheduleTimeReader,
    ScheduleTimeReader.of({
      read: ({ words, zone, now }) => {
        const known = Object.hasOwn(readings, words.trim().toLowerCase())
          ? readings[words.trim().toLowerCase()]
          : undefined;

        return Effect.succeed(
          known === undefined
            ? ScheduleTimeReading.cases.Unreadable.make({})
            : ScheduleTimeReading.cases.Read.make({
                rule: known.rule,
                zone,
                reading: known.reading,
                nextFiringAt: nextFiring(known.rule, zone, now),
              })
        );
      },
    })
  );
