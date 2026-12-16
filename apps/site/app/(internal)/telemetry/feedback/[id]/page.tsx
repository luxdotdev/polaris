import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireAdmin } from "../../../../../lib/telemetry/adminSession";
import { FeedbackView } from "../_components/view";
import { loadFeedbackPage } from "../_lib/page";

export const dynamic = "force-dynamic";

/** Behind the gate like the dashboards' titles, so a non-admin's 404 never names the page. */
export async function generateMetadata(): Promise<Metadata> {
  await requireAdmin();

  return { title: "Feedback · Internal", robots: { index: false, follow: false } };
}

/** The page Linear issues link to: one Feedback record, for admins only. */
export default async function FeedbackPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const admin = await requireAdmin();
  const data = await loadFeedbackPage((await params).id, admin);

  if (data === null) notFound();

  return <FeedbackView record={data.record} bundle={data.bundle} bundleHref={data.bundleHref} />;
}
