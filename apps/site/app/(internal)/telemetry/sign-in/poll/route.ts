import { defaultSignInDeps, pollSignIn } from "../../../../../lib/telemetry/adminSession";

export const runtime = "nodejs";

export const POST = (request: Request): Promise<Response> =>
  pollSignIn(request, defaultSignInDeps());
