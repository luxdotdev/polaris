import { links, site } from "../components/links";
import {
  EmailButton,
  EmailNote,
  EmailScene,
  EmailShell,
  EmailText,
  EmailTitle,
} from "./_components";

export const downloadSubject = "Polaris for Mac";

/** Sent when someone on a phone asks for the Mac download; it holds no recipient data. */
export function DownloadEmail() {
  return (
    <EmailShell preview="Your link to download Polaris on your Mac.">
      <EmailScene />
      <EmailTitle>Polaris for Mac</EmailTitle>
      <EmailText>
        Here is the download link you asked for. Open this email on your Mac to install Polaris.
      </EmailText>
      <EmailButton href={`${site.origin}${links.download}`}>Download for macOS</EmailButton>
      <EmailNote>For Macs with Apple silicon.</EmailNote>
    </EmailShell>
  );
}

export default DownloadEmail;
