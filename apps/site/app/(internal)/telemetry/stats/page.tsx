import { redirect } from "next/navigation";
import { requireAdmin } from "../../../../lib/telemetry/adminSession";
import { DEFAULT_ORIGIN, previewBase, previewMetadata } from "./_lib/preview";

export const generateMetadata = previewMetadata("Models");

export default async function PreviewIndex() {
  await requireAdmin();
  redirect(previewBase(DEFAULT_ORIGIN));
}
