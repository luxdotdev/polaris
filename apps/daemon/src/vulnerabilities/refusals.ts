import { BOOK_REFUSALS, VulnerabilityRefused } from "@polaris/protocol";

/** A part of ADR 0146 whose owner has not landed it: `what` finishes "… is not available yet". */
export const notYetAvailable = (what: string) =>
  new VulnerabilityRefused({
    code: BOOK_REFUSALS.notAvailable,
    message: `${what} is not available yet on this Host`,
    fix: "Nothing was read or changed. Use this checkout's own Vulnerabilities for now.",
  });

/** An authoritative guard refused a change the caller's view did not rule out. */
export const writeUnavailable = () =>
  new VulnerabilityRefused({
    code: "E-WRITE-UNAVAILABLE",
    message: "The change could not be applied. Nothing was recorded",
    fix: "Call vulnerabilities for the current view, or wait for the review to settle.",
  });
