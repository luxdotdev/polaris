import { NextResponse, type NextRequest } from "next/server";
import { hideFromVisitor, SESSION_COOKIE } from "./lib/telemetry/adminSession";

/** The telemetry gate runs before rendering, so a non-admin's 404 is the site's ordinary one. */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const path = request.nextUrl.pathname;
  const session = request.cookies.get(SESSION_COOKIE)?.value;

  const directAdapter =
    path === "/api/_telemetry-sign-in" || path.startsWith("/api/_telemetry-sign-in/");

  if (directAdapter || (await hideFromVisitor(path, session, process.env))) {
    return NextResponse.rewrite(new URL("/_not-found-telemetry", request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/telemetry", "/telemetry/:path*", "/api/_telemetry-sign-in/:path*"],
};
