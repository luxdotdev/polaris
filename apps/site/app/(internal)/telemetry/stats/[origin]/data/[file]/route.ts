import { cookies } from "next/headers";
import { findExport, toCsv, toJson } from "../../../../../../../lib/stats/export";
import {
  devAdmin,
  readSession,
  SESSION_COOKIE,
} from "../../../../../../../lib/telemetry/adminSession";
import { parseOrigin, previewSnapshot } from "../../../_lib/preview";

// Per request, behind the admin session: these figures skip the floor.
export const dynamic = "force-dynamic";

const PRIVATE = { "Cache-Control": "private, no-store" } as const;

const notFound = () =>
  new Response("Not found", { status: 404, headers: { ...PRIVATE, "Content-Type": "text/plain" } });

/** The preview's downloads: floor off, for admins only, never cached by anyone but the browser. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ origin: string; file: string }> }
) {
  const session = (await cookies()).get(SESSION_COOKIE)?.value;
  const admin = devAdmin(process.env) ?? (await readSession(session, process.env));
  const { origin: rawOrigin, file } = await params;
  const origin = parseOrigin(rawOrigin);
  const entry = findExport(file);

  if (admin === null || origin === null || entry === undefined) return notFound();

  const snapshot = await previewSnapshot(origin);

  if (snapshot === null) return notFound();
  const json = entry.format === "json";

  return new Response(json ? toJson(snapshot, entry.range) : toCsv(snapshot, entry.range), {
    headers: {
      ...PRIVATE,
      "Content-Type": json ? "application/json; charset=utf-8" : "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${entry.file}"`,
    },
  });
}
