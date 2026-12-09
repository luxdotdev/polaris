import { publicStats } from "../../../../lib/stats";
import {
  EXPORT_FILES,
  findExport,
  LICENSE,
  toCsv,
  toJson,
  unavailableCsv,
  unavailableJson,
} from "../../../../lib/stats/export";

// The /stats downloads, rebuilt with the pages once a day.
export const revalidate = 86_400;

export const dynamicParams = false;

export const generateStaticParams = () => EXPORT_FILES.map(({ file }) => ({ file }));

export async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
  const entry = findExport((await params).file);

  if (entry === undefined) return new Response("Not found", { status: 404 });
  const stats = await publicStats();
  const json = entry.format === "json";

  const body = stats.available
    ? json
      ? toJson(stats.snapshot, entry.range)
      : toCsv(stats.snapshot, entry.range)
    : json
      ? unavailableJson()
      : unavailableCsv();

  return new Response(body, {
    headers: {
      "Content-Type": json ? "application/json; charset=utf-8" : "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${entry.file}"`,
      Link: `<${LICENSE.url}>; rel="license"`,
    },
  });
}
