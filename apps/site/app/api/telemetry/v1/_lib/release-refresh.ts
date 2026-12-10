import { timingSafeEqual } from "node:crypto";
import { apiNotFound } from "../../../../../lib/api-error";
import { accepted, unavailable } from "./http";
import { sha256 } from "./ingest";

export function releaseRefreshRoute(secret: string | undefined, refresh: () => Promise<boolean>) {
  const expected = secret ? Buffer.from(sha256(`Bearer ${secret}`), "hex") : null;

  return async (request: Request) => {
    if (expected === null) return apiNotFound();
    const actual = Buffer.from(sha256(request.headers.get("authorization") ?? ""), "hex");

    if (!timingSafeEqual(actual, expected)) return apiNotFound();

    try {
      return (await refresh()) ? accepted() : unavailable();
    } catch {
      return unavailable();
    }
  };
}
