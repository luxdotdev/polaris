/**
 * The session feature: the Orchestrator's Intent (conversation and composer)
 * and Output (the Turn's diff) for one Agent Session, and the new-session
 * page. The shell places them; selection stays with the shell.
 */
export { NewSessionPage, type NewSessionPageProps } from "./ui/NewSessionPage.tsx";

export { BackgroundFailureToasts } from "./ui/BackgroundFailureToasts.tsx";

export { SessionIntent, type SessionViewProps } from "./ui/SessionIntent.tsx";

export { type OutputLead, SessionOutput, type SessionOutputProps } from "./ui/SessionOutput.tsx";

export { OutputRail } from "./output/OutputRail.tsx";

export { closeSubagent, OutputTab, useShownSubagent } from "./ui/SubagentOutput.tsx";

export {
  hideOutput,
  offerOutput,
  showOutput,
  toggleOutput,
  useOutputShown,
} from "./output/actions.ts";

export { onAgentTab, pickBrowser } from "./output/browser.ts";

export { BrowserOutputTab } from "./ui/BrowserOutput.tsx";

export { onAgentSimulator, pickSimulator } from "./output/simulator.ts";

export {
  clampOverlay,
  clampWidth,
  defaultOverlayWidth,
  defaultWidth,
  isNarrow,
  KEY_STEP,
  OutputView,
  outputViewOf,
  overlayCss,
  RAIL_WIDTH,
  STRIP_WIDTH,
  widthCss,
} from "./output/layout.ts";

export { setOutputCovers } from "./output/open.ts";

export { openChanges } from "./output/rail/open.ts";

export { ChangesIcon } from "./output/rail/parts.tsx";

export { showHint } from "./output/OutputRail.tsx";

export { showAside, useAsideTabVisible } from "./aside/index.ts";

export { useSimulatorTab } from "./ui/SimulatorOutput.tsx";

export { useFilesTick } from "./output/watch.ts";

export { setOutputWidth, useOutputWidth } from "./output/width.ts";

export {
  SessionChromeContext,
  type PolarisCardArgs,
  polarisAuthored,
  type SessionChrome,
  type SteerCardArgs,
} from "./chrome.ts";

export { bannerEntry, type BannerEntry, recordBanner } from "./banners.ts";

export { updateDraft } from "./state.ts";

export { LiveView, type LiveViewProps } from "./ui/computerUse/LiveView.tsx";

export { type LatestMessage, latestMessage } from "./model/latestMessage.ts";

export { feedWell, type LiveWellView } from "./model/liveWell.ts";

export { LiveWell } from "./ui/liveWell.tsx";

export { Markdown } from "./ui/markdown/index.tsx";

export { currentDesktopRun } from "./model/computerUse/session.ts";

export { controlledRun, type DesktopRun } from "./model/computerUse/index.ts";

export { useControlledApp } from "./ui/computerUse/controlled.ts";
