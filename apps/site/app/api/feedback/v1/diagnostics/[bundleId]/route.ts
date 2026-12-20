import { live } from "../../_lib/runtime";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ bundleId: string }> }
) {
  return live.diagnostics(request, (await params).bundleId);
}
