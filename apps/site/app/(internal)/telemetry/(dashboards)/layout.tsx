import type { ReactNode } from "react";
import { requireAdmin } from "../../../../lib/telemetry/adminSession";

/** The dashboards' gate; each page and its metadata check it again, since layouts render apart. */
export default async function DashboardsLayout({ children }: { readonly children: ReactNode }) {
  await requireAdmin();

  return children;
}
