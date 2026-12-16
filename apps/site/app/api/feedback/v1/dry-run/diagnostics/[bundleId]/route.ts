import { routes } from "../../../_lib/ingest";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ bundleId: string }> }
) {
  return routes(null).diagnostics(request, (await params).bundleId);
}
