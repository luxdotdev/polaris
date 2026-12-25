import { PLAN_LIMIT_TOOLS_KEY } from "@polaris/protocol";
import { Deferred, Effect, Exit } from "effect";
import { hostSettings, hostSettingsPath, subscribeSettings } from "../../settings/index.ts";

const CODEXBAR = "usage.codexbar";

/** The Host Setting that lets the Daemon run providers' own tools for Plan Limits (V-29). */
export interface LimitToolsSetting {
  readonly enabled: Effect.Effect<boolean>;
  /** Hears each change of the setting, never a write that keeps its value. */
  readonly subscribe: (changed: (on: boolean) => void) => () => void;
}

/** The Host Settings over the programs that report Plan Limits; unreadable settings read off. */
export const limitSourceSettings = (path: () => string = hostSettingsPath) => {
  const read = (key: string) => {
    const { value } = hostSettings(path()).get(key);

    return value === false || value === true ? value : null;
  };

  const setting = (key: string) =>
    Effect.try(() => read(key)).pipe(Effect.orElseSucceed(() => false));

  /** Calls `changed` when the setting turns off or on, never on a write that keeps it. */
  const onChange = (key: string, changed: (on: boolean) => void) => {
    let was = Effect.runSync(setting(key)) !== false;

    return subscribeSettings(path(), (keys) => {
      if (!keys.includes(key)) return;
      const on = read(key) !== false;

      if (on === was) return;
      was = on;
      changed(on);
    });
  };

  const limitTools: LimitToolsSetting = {
    enabled: Effect.map(setting(PLAN_LIMIT_TOOLS_KEY), (value) => value !== false),
    subscribe: (changed) => onChange(PLAN_LIMIT_TOOLS_KEY, changed),
  };

  return {
    limitTools,
    codexBarSetting: setting(CODEXBAR),
    subscribeCodexBarOff: (off: () => void) =>
      subscribeSettings(path(), (keys) => {
        if (keys.includes(CODEXBAR) && read(CODEXBAR) === false) off();
      }),
    subscribeCodexBarOn: (on: () => void) =>
      onChange(CODEXBAR, (now) => {
        if (now) on();
      }),
  };
};

/**
 * Runs work only while the setting is on, and interrupts it the moment the user turns it off.
 * `turned` hears each change at once.
 */
export const toolSwitch = Effect.fnUntraced(function* (
  setting: LimitToolsSetting | undefined,
  turned: (on: boolean) => void
) {
  let stop = Deferred.makeUnsafe<void>();
  let turnedOff = false;

  if (setting !== undefined) {
    const unsubscribe = setting.subscribe((on) => {
      if (!on) {
        Deferred.doneUnsafe(stop, Exit.void);
        stop = Deferred.makeUnsafe<void>();
        turnedOff = true;
      }

      turned(on);
    });

    yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
  }

  const enabled = setting?.enabled ?? Effect.succeed(true);

  /** `drop` runs first when the setting went off since the last call, even if it is on again. */
  const whileOn = Effect.fnUntraced(function* (
    work: Effect.Effect<void>,
    drop: Effect.Effect<void>
  ) {
    const stopped = stop;

    if (turnedOff) {
      turnedOff = false;
      yield* drop;
    }

    if (!(yield* enabled) || stopped !== stop) return;
    yield* Effect.raceFirst(work, Deferred.await(stopped));
  });

  return { enabled, whileOn };
});
