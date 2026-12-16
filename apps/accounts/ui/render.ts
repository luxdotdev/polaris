/** The markup for one page in one state: the server's first paint and every client render. */
import { Match } from "effect";
import type { Clock } from "./format.ts";
import type { Page } from "./route.ts";
import type { State } from "./state.ts";
import { settingsView } from "./view/settings.ts";
import {
  addPasskeyView,
  createView,
  signedOutView,
  stepUpView,
  type Ceremony,
} from "./view/solo.ts";

export interface Screen {
  readonly page: Page;
  readonly server: string;
  readonly clock: Clock;
  readonly state: State;
  readonly ceremony: Ceremony;
}

const signedOut = (state: State) =>
  Match.valueTags(state.load, {
    SignedOut: () => true,
    Loading: () => false,
    Failed: () => false,
    Ready: () => false,
  });

const loginOf = (state: State) =>
  Match.valueTags(state.load, {
    Ready: ({ account }) => account.login,
    SignedOut: () => null,
    Loading: () => null,
    Failed: () => null,
  });

export const renderScreen = (screen: Screen) => {
  if (signedOut(screen.state)) return signedOutView(screen.server);

  return Match.valueTags(screen.page, {
    Settings: ({ page }) =>
      settingsView({ page, state: screen.state, clock: screen.clock, server: screen.server }),
    Create: () => createView(screen.server),
    AddPasskey: () => addPasskeyView(screen.server, loginOf(screen.state), screen.ceremony),
    StepUp: ({ resume }) => stepUpView(screen.server, screen.ceremony, resume),
  });
};
