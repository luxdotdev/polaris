import { VulnerabilityRefused } from "@polaris/protocol";

/** An authoritative guard refused a change the caller's view did not rule out. */
export const writeUnavailable = () =>
  new VulnerabilityRefused({
    code: "E-WRITE-UNAVAILABLE",
    message: "The change could not be applied. Nothing was recorded",
    fix: "Call vulnerabilities for the current view, or wait for the review to settle.",
  });
