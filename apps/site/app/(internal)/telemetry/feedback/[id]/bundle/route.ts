import { cookies } from "next/headers";
import { feedbackBucket } from "../../../../../api/feedback/_lib/store";
import {
  devAdmin,
  readSession,
  SESSION_COOKIE,
  sessionSecret,
} from "../../../../../../lib/telemetry/adminSession";
import { checkBundleToken } from "../../_lib/link";
import { parseFeedbackId, readBundle, readFeedback } from "../../_lib/record";

export const dynamic = "force-dynamic";

const PRIVATE = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
} as const;

const text = (status: number, body: string) =>
  new Response(body, {
    status,
    headers: { ...PRIVATE, "Content-Type": "text/plain; charset=utf-8" },
  });

const notFound = () => text(404, "Not found");

const GONE = "This diagnostics bundle has expired. Bundles are kept for 30 days.";

const LINK_EXPIRED = "This download link has expired. Reload the Feedback page for a new one.";

/** An admin's diagnostics download: the session and a five-minute link for this record, both. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = (await cookies()).get(SESSION_COOKIE)?.value;
  const admin = devAdmin(process.env) ?? (await readSession(session, process.env));
  const secret = sessionSecret(process.env);
  const id = parseFeedbackId((await params).id);

  if (admin === null || secret === null || id === null) return notFound();

  const now = Date.now();
  const token = new URL(request.url).searchParams.get("t");
  const check = checkBundleToken(secret, id, admin.personId, token, now);

  if (check === "invalid") return notFound();

  if (check === "expired") return text(410, LINK_EXPIRED);

  const bucket = feedbackBucket(process.env);
  const record = await readFeedback(bucket, id, now);

  if (record === null) return notFound();

  const bundle = await readBundle(bucket, record, now);

  if (bundle.kind === "missing") return notFound();

  if (bundle.kind === "gone") return text(410, GONE);

  return new Response(bundle.text, {
    headers: {
      ...PRIVATE,
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="feedback-${id}-diagnostics.json"`,
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
