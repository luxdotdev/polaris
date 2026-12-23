/** What Traces says on a Host whose Daemon is too old for it: the mode's and its shell's one copy. */
import { PixelAlertIcon } from "@polaris/ui";
import { ModeNotice } from "../../../shell/ModeFrame.tsx";

export const TracesUnsupported = ({ title }: { title: string }) => (
  <ModeNotice
    testId="traces-unsupported"
    icon={<PixelAlertIcon size={24} className="text-text-strong" />}
    title={title}
    fact="Update the daemon in Settings → Hosts to see this checkout's traces"
  />
);
