/** The markup for one page in one state: the server's first paint and every client render. */
import { Match } from "effect";
import { Bind } from "./flows.ts";
import type { Clock } from "./format.ts";
import type { Recovery } from "./flows.ts";
import type { Page } from "./route.ts";
import type { State } from "./state.ts";
import { bindView, recoverView } from "./view/recover.ts";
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
  readonly recovery: Recovery;
  readonly bind: Bind;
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
  const login = loginOf(screen.state);

  if (signedOut(screen.state))
    return Match.valueTags(screen.page, {
      BindHost: () => bindView(screen.server, null, Bind.SignedOut(), screen.clock),
      Settings: () => signedOutView(screen.server),
      Create: () => signedOutView(screen.server),
      AddPasskey: () => signedOutView(screen.server),
      StepUp: () => signedOutView(screen.server),
      Recover: () => signedOutView(screen.server),
    });

  return Match.valueTags(screen.page, {
    Settings: ({ page }) =>
      settingsView({ page, state: screen.state, clock: screen.clock, server: screen.server }),
    Create: () => createView(screen.server),
    AddPasskey: () => addPasskeyView(screen.server, login, screen.ceremony),
    StepUp: ({ resume }) => stepUpView(screen.server, screen.ceremony, resume),
    Recover: () => recoverView(screen.server, login, screen.recovery, screen.clock),
    BindHost: () => bindView(screen.server, login, screen.bind, screen.clock),
  });
};
