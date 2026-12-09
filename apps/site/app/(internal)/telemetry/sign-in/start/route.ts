import { defaultSignInDeps, startSignIn } from "../../../../../lib/telemetry/adminSession";

export const runtime = "nodejs";

export const POST = (request: Request): Promise<Response> =>
  startSignIn(request, defaultSignInDeps());
