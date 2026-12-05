/**
 * Feeds each session's Turn outcomes to `HarnessSignIn` (ENG-1153): a Turn refused for its
 * sign-in re-probes and shows the Harness signed out; a completed one clears that.
 */
import { Effect, Stream } from "effect";
import type { HarnessSignIn } from "./availability/Availability.ts";
import { HarnessEvent, type HarnessDriver } from "./HarnessDriver.ts";

type SignIn = Pick<HarnessSignIn["Service"], "signInRefused" | "signInWorked">;

const isTurnEnded = HarnessEvent.$is("TurnEnded");

/** The driver, with every session it opens reporting sign-in outcomes to `availability`. */
export const watchSignIn = (driver: HarnessDriver, signIn: SignIn): HarnessDriver => {
  const onEvent = (event: HarnessEvent) => {
    if (!isTurnEnded(event)) return Effect.void;

    if (event.signInRefused === true) return signIn.signInRefused(driver.kind);

    return event.status === "completed" ? signIn.signInWorked(driver.kind) : Effect.void;
  };

  return {
    ...driver,
    open: (options) =>
      Effect.map(driver.open(options), (session) => ({
        ...session,
        events: Stream.tap(session.events, onEvent),
      })),
  };
};
