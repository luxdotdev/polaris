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
  const outcome = (event: HarnessEvent) => {
    if (!isTurnEnded(event)) return null;

    if (event.signInRefused === true) return signIn.signInRefused(driver.kind);

    return event.status === "completed" ? signIn.signInWorked(driver.kind) : null;
  };

  // Forked: the session's events never wait on a probe.
  const onEvent = (event: HarnessEvent) => {
    const report = outcome(event);

    return report === null ? Effect.void : Effect.asVoid(Effect.forkDetach(report));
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
