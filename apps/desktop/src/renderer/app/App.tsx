/** The renderer root: providers around the shell. */
import { CopyProvider, Toaster, TooltipProvider } from "@polaris/ui";
import { StrictMode } from "react";
import {
  type Onboarding,
  OnboardingProvider,
  settledOnboarding,
} from "../features/onboarding/index.ts";
import { type AppContextValue, AppProvider } from "../shell/hooks.ts";
// Not the feature's index: it reaches slots.tsx, which must load after the shell's features.
import { UpgradeStatusPublisher } from "../features/machines/updates/UpgradeStatus.tsx";
import { LinkedPullsPublisher } from "../features/accept/index.ts";
// The feeds module, not the feature index: the index pulls in the slots that this file renders.
import { ConstellationFeeds } from "../features/constellation/feeds.tsx";
import { BrowserForget, BrowserPopouts, BrowserWorking } from "../features/browser/index.ts";
import { NeedsYouPublisher } from "../features/needs-you/index.ts";
import { ScheduleAlertToasts } from "../features/schedule/index.ts";
import { BackgroundFailureToasts } from "../features/session/index.ts";
import {
  CodexBarHosts,
  IdleCompactionPublisher,
  VisualsPublisher,
  ScheduleTimeReaderPublisher,
  SuggestedRepliesPublisher,
  DeveloperModePublisher,
  ProductTelemetryPublisher,
} from "../features/settings/index.ts";
import { PullsPublisher } from "../features/pulls/index.ts";
// Not the feature's index: that loads the Review view's chunk.
import { CheckoutPublisher } from "../features/review/checkout/Publisher.tsx";
import { writeClipboard } from "../features/clipboard.ts";
import { PaneBoundary } from "../features/crash/index.ts";
import { UserAccessWatcher } from "../features/userAccess/index.ts";
import { hasClientCapability } from "../features/bridge.ts";
import { WebAppWatcher } from "../features/devices/index.ts";
import { Shell } from "./Shell.tsx";

export interface AppProps {
  readonly value: AppContextValue;
  /** Absent in the fixture previews: the welcome already seen, no home fallback. */
  readonly onboarding?: Onboarding;
}

const settled = settledOnboarding();

export const App = ({ value, onboarding = settled }: AppProps) => (
  <StrictMode>
    <PaneBoundary pane="shell">
      <AppProvider value={value}>
        <OnboardingProvider value={onboarding}>
          <CopyProvider write={writeClipboard}>
            <TooltipProvider>
              <Shell />
              <NeedsYouPublisher />
              <ScheduleAlertToasts />
              <BackgroundFailureToasts />
              <CodexBarHosts />
              <IdleCompactionPublisher />
              <VisualsPublisher />
              <SuggestedRepliesPublisher />
              <ScheduleTimeReaderPublisher />
              <DeveloperModePublisher />
              <ProductTelemetryPublisher />
              {hasClientCapability("github") ? (
                <>
                  <PullsPublisher />
                  <CheckoutPublisher />
                  <LinkedPullsPublisher />
                </>
              ) : null}
              <ConstellationFeeds />
              {hasClientCapability("browser") ? (
                <>
                  <BrowserForget />
                  <BrowserWorking />
                  <BrowserPopouts />
                </>
              ) : null}
              {hasClientCapability("machines") ? <UpgradeStatusPublisher /> : null}
              {hasClientCapability("accounts") ? (
                <>
                  <UserAccessWatcher />
                  <WebAppWatcher />
                </>
              ) : null}
              <Toaster />
            </TooltipProvider>
          </CopyProvider>
        </OnboardingProvider>
      </AppProvider>
    </PaneBoundary>
  </StrictMode>
);
