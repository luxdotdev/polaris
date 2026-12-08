import { Effect } from "effect";
import { hostSettings, hostSettingsPath, subscribeSettings } from "../../settings/index.ts";

const KEY = "usage.codexbar";

export const codexBarSettings = (path: () => string = hostSettingsPath) => {
  const read = () => {
    const { value } = hostSettings(path()).get(KEY);

    return value === false || value === true ? value : null;
  };

  return {
    codexBarSetting: Effect.try(read).pipe(Effect.orElseSucceed(() => false)),
    subscribeCodexBarOff: (off: () => void) =>
      subscribeSettings(path(), (keys) => {
        if (keys.includes(KEY) && read() === false) off();
      }),
    /** Calls `on` when the setting leaves `false`, never on a write that keeps it on. */
    subscribeCodexBarOn: (on: () => void) => {
      let was = Effect.runSync(Effect.orElseSucceed(Effect.try(read), () => false));

      return subscribeSettings(path(), (keys) => {
        if (!keys.includes(KEY)) return;
        const now = read();

        if (was === false && now !== false) on();
        was = now;
      });
    },
  };
};
