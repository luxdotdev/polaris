import type { Viewport } from "next";
import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { requireAdmin } from "../../../../../lib/telemetry/adminSession";
import { RangeProvider } from "../../../../stats/_components/range";
import { ShellFrame } from "../../_components/shell";
import { PublicStatusBanner } from "../_components/banner";
import { OriginControl } from "../_components/origin";
import {
  parseOrigin,
  PREVIEW_PATH,
  previewBase,
  previewSnapshot,
  publicStatus,
} from "../_lib/preview";
import "../../../../stats/stats.css";

export const viewport: Viewport = { colorScheme: "dark", themeColor: "#151618" };

/** The public views, dark as on /stats, under the dashboards' tabs; downloads stay admin-only. */
export default async function PreviewLayout({
  children,
  params,
}: {
  readonly children: ReactNode;
  readonly params: Promise<{ readonly origin: string }>;
}) {
  await requireAdmin();
  const origin = parseOrigin((await params).origin);

  if (origin === null) notFound();

  const [status, snapshot] = await Promise.all([publicStatus(), previewSnapshot(origin)]);
  const source = snapshot === null ? null : snapshot.sample ? "fixtures" : "axiom";

  return (
    <div className="stats-dark">
      <ShellFrame active="stats" filters={null} source={source}>
        <PublicStatusBanner status={status} />
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <OriginControl base={PREVIEW_PATH} origin={origin} />
        </div>
        <RangeProvider base={previewBase(origin)} exports={snapshot !== null}>
          <main className="bg-site-ground text-site-copy flex flex-col gap-5 rounded-[12px] px-5 pb-12 md:px-8">
            {children}
          </main>
        </RangeProvider>
      </ShellFrame>
    </div>
  );
}
