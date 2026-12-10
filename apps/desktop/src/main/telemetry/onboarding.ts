/**
 * The onboarding funnel as this Desktop App sees it (ADR 0142, ENG-1384): each milestone fires
 * once per install, is kept until a Report carries it, and survives a restart in between.
 */
import { readPrivateFile, replacePrivateFile } from "@polaris/telemetry/send/files";
import {
  ONBOARDING_MILESTONES,
  type OnboardingMilestone,
  OnboardingMilestone as Milestone,
  toUtcHour,
  UtcHour,
} from "@polaris/telemetry/schema";
import { Option, Schema } from "effect";

const OnboardingState = Schema.Struct({
  /** The UTC day this install first ran (`YYYY-MM-DD`). */
  firstDay: Schema.String,
  /** Each milestone reached, with the hour it fell in. */
  reached: Schema.Array(Schema.Struct({ milestone: Milestone, hour: UtcHour })),
  /** Milestones a queued Report already carries. */
  reported: Schema.Array(Milestone),
});

type OnboardingState = typeof OnboardingState.Type;

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(OnboardingState));

const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10);

export interface OnboardingOptions {
  readonly path: string;
  readonly now: () => number;
  /** An install from before this log existed: its funnel is history, so nothing fires. */
  readonly preexisting: boolean;
}

export const onboardingLog = ({ path, now, preexisting }: OnboardingOptions) => {
  const save = (state: OnboardingState) => {
    replacePrivateFile(path, JSON.stringify(state));

    return state;
  };

  const open = (): OnboardingState => {
    const raw = readPrivateFile(path, 4096);
    const saved = raw === undefined ? undefined : Option.getOrUndefined(decode(raw));

    if (saved !== undefined) return saved;
    const at = now();
    const hour = toUtcHour(at);

    if (!preexisting)
      return save({
        firstDay: dayOf(at),
        reached: [{ milestone: "installed", hour }],
        reported: [],
      });

    const reached = ONBOARDING_MILESTONES.map((milestone) => ({ milestone, hour }));

    return save({ firstDay: dayOf(at), reached, reported: ONBOARDING_MILESTONES });
  };

  let state = open();

  /** Records a milestone the first time; true when this call reached it. */
  const reach = (milestone: OnboardingMilestone): boolean => {
    if (state.reached.some((r) => r.milestone === milestone)) return false;
    const hour = toUtcHour(now());
    state = save({ ...state, reached: [...state.reached, { milestone, hour }] });

    return true;
  };

  return {
    reach,
    /** Activity now: on a later UTC day than the first, the user has returned. */
    active: () => (dayOf(now()) === state.firstDay ? false : reach("returned-second-day")),
    /** Milestones reached but not yet in a Report, with their hours. */
    unreported: (): ReadonlyArray<readonly [OnboardingMilestone, UtcHour]> =>
      state.reached.flatMap(({ milestone, hour }) =>
        state.reported.includes(milestone) ? [] : [[milestone, hour] as const]
      ),
    markReported: (milestones: ReadonlyArray<OnboardingMilestone>) => {
      const fresh = milestones.filter((m) => !state.reported.includes(m));

      if (fresh.length > 0) state = save({ ...state, reported: [...state.reported, ...fresh] });
    },
  };
};

export type OnboardingLog = ReturnType<typeof onboardingLog>;
