import { redirect } from "next/navigation";
import { requireAdmin } from "../../../../lib/telemetry/adminSession";
import { dashboardMetadata } from "../_lib/page";

export const generateMetadata = dashboardMetadata("Dashboards");

export default async function TelemetryIndex() {
  await requireAdmin();
  redirect("/telemetry/latency");
}
