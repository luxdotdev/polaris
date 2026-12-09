import { NextResponse, type NextRequest } from "next/server";
import { hideFromVisitor, SESSION_COOKIE } from "./lib/telemetry/adminSession";

/** The telemetry gate runs before rendering, so a non-admin's 404 is the site's ordinary one. */
export function proxy(request: NextRequest): NextResponse {
  const session = request.cookies.get(SESSION_COOKIE)?.value;

  if (!hideFromVisitor(request.nextUrl.pathname, session, process.env)) return NextResponse.next();

  return NextResponse.rewrite(new URL("/_not-found-telemetry", request.url));
}

export const config = { matcher: ["/telemetry", "/telemetry/:path*"] };
