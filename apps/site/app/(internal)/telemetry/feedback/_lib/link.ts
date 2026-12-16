/** Short-lived download links for a diagnostics bundle, bound to one record and one admin. */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { FeedbackId } from "@polaris/feedback";
import { feedbackAdminPath } from "../../../../api/feedback/_lib/adminUrl";

export const BUNDLE_LINK_TTL_S = 5 * 60;

const mac = (secret: Uint8Array, id: FeedbackId, personId: string, expires: number) =>
  createHmac("sha256", secret)
    .update(`feedback-bundle.${id}.${personId}.${expires}`)
    .digest("base64url");

/** `<expires>.<mac>`; the admin's session must still hold when the link is followed. */
export function bundleToken(
  secret: Uint8Array,
  id: FeedbackId,
  personId: string,
  now: number
): string {
  const expires = Math.floor(now / 1000) + BUNDLE_LINK_TTL_S;

  return `${expires}.${mac(secret, id, personId, expires)}`;
}

export const bundleHref = (id: FeedbackId, token: string): string =>
  `${feedbackAdminPath(id)}/bundle?t=${encodeURIComponent(token)}`;

export type TokenCheck = "valid" | "expired" | "invalid";

export function checkBundleToken(
  secret: Uint8Array,
  id: FeedbackId,
  personId: string,
  token: string | null,
  now: number
): TokenCheck {
  const [expiresText, signature, ...rest] = (token ?? "").split(".");

  if (expiresText === undefined || signature === undefined || rest.length > 0) return "invalid";

  if (!/^\d{1,12}$/.test(expiresText)) return "invalid";

  const expires = Number(expiresText);
  const expected = Buffer.from(mac(secret, id, personId, expires), "base64url");
  const given = Buffer.from(signature, "base64url");

  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return "invalid";

  const at = Math.floor(now / 1000);

  if (expires - at > BUNDLE_LINK_TTL_S) return "invalid";

  return expires > at ? "valid" : "expired";
}
