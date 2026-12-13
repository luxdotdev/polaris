import { Unsupported, VulnerabilityRpcs } from "@polaris/protocol";
import { Effect, Stream } from "effect";

const request = () => Effect.fail(new Unsupported({ capability: "vulnerabilities" }));

const feed = () => Stream.fail(new Unsupported({ capability: "vulnerabilities" }));

/** Fallbacks for a server without the Vulnerabilities handlers (tests); `polaris serve` mounts the real ones. */
export const vulnerabilityDefaults = VulnerabilityRpcs.toLayer({
  "vulnerabilities.list": request,
  "vulnerabilities.read": request,
  "vulnerabilities.watch": feed,
  "vulnerabilities.dismiss": request,
  "vulnerabilities.reopen": request,
  "vulnerabilities.merge": request,
  "vulnerabilities.import": request,
  "vulnerabilities.books": request,
});
