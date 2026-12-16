import { dryRun } from "../../../_lib/runtime";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ bundleId: string }> }
) {
  return dryRun.diagnostics(request, (await params).bundleId);
}
