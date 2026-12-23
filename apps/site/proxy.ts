import { NextResponse, type NextRequest } from "next/server";
import {
  hideFromVisitor,
  lapsedSession,
  safeNext,
  SESSION_COOKIE,
  SIGN_IN_PATH,
  SIGN_OUT_PATH,
} from "./lib/telemetry/adminSession";

/** The telemetry gate runs before rendering, so a non-admin's 404 is the site's ordinary one. */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const path = request.nextUrl.pathname;
  const session = request.cookies.get(SESSION_COOKIE)?.value;

  const directAdapter =
    path === "/api/_telemetry-sign-in" || path.startsWith("/api/_telemetry-sign-in/");

  if (directAdapter || !(await hideFromVisitor(path, session, process.env))) {
    return directAdapter ? notFound(request) : NextResponse.next();
  }

  if (!(await lapsedSession(session, process.env))) return notFound(request);

  // The sign-out route clears a lapsed cookie; a redirect here would leave it in place.
  return path === SIGN_OUT_PATH && request.method === "POST"
    ? NextResponse.next()
    : toSignIn(request);
}

const notFound = (request: NextRequest) =>
  NextResponse.rewrite(new URL("/_not-found-telemetry", request.url));

/** Only a lapsed admin session gets here; anyone else sees the ordinary 404. */
function toSignIn(request: NextRequest): NextResponse {
  const target = new URL(SIGN_IN_PATH, request.url);
  const next = safeNext(`${request.nextUrl.pathname}${request.nextUrl.search}`);

  if (next !== null) target.searchParams.set("next", next);

  const result = NextResponse.redirect(target, 303);
  result.headers.set("cache-control", "private, no-store");
  result.headers.set("referrer-policy", "no-referrer");

  return result;
}

export const config = {
  matcher: ["/telemetry", "/telemetry/:path*", "/api/_telemetry-sign-in/:path*"],
};
