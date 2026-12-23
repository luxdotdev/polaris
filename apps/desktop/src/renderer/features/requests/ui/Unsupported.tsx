/** What Requests says on a Host whose Daemon is too old for it: the mode's and its shell's one copy. */
import { PixelAlertIcon } from "@polaris/ui";
import { ModeNotice } from "../../../shell/ModeFrame.tsx";

export const RequestsUnsupported = ({ title }: { title: string }) => (
  <ModeNotice
    testId="requests-unsupported"
    icon={<PixelAlertIcon size={24} className="text-text-strong" />}
    title={title}
    fact="Upgrade the daemon in Settings → Hosts to send requests from this checkout"
  />
);
