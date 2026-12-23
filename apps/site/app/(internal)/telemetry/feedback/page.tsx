import type { Metadata } from "next";
import { requireAdmin } from "../../../../lib/telemetry/adminSession";
import { FeedbackList } from "./_components/list";
import { loadFeedbackIndex } from "./_lib/recent";

export const dynamic = "force-dynamic";

/** Behind the gate like the dashboards' titles, so a non-admin's 404 never names the page. */
export async function generateMetadata(): Promise<Metadata> {
  await requireAdmin();

  return { title: "Feedback · Internal", robots: { index: false, follow: false } };
}

/** Recent Feedback for admins only; the weekly digest's button opens it. */
export default async function FeedbackIndexPage() {
  await requireAdmin();
  const { index, now } = await loadFeedbackIndex();

  return <FeedbackList index={index} now={now} />;
}
