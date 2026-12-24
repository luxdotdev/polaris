/**
 * The one stand-in for `next/headers`, which only answers inside a Next request: `cookies()`
 * reads the session cookie a test sets here. Import it before the pages under test.
 */
import { plugin } from "bun";

interface SignedInRequest {
  sessionCookie: string | undefined;
}

export const request: SignedInRequest = { sessionCookie: undefined };

const cookies = async () => ({
  get: (name: string) =>
    name === "polaris_telemetry_session" && request.sessionCookie !== undefined
      ? { name, value: request.sessionCookie }
      : undefined,
});

plugin({
  name: "next-headers-stub",
  setup(build) {
    build.module("next/headers", () => ({ exports: { cookies }, loader: "object" }));
  },
});
