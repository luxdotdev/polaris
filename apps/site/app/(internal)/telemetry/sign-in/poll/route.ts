import { Option, Schema } from "effect";
import { cookies } from "next/headers";
import { SESSION_COOKIE, SESSION_MAX_AGE_S } from "../../_lib/admin";
import { pollSignIn, PollBody } from "../../_lib/signIn";

const decodeBody = Schema.decodeUnknownOption(Schema.fromJsonString(PollBody));

/** 202 while pending; 204 with the session cookie for an admin; 404 for anyone else. */
export async function POST(request: Request): Promise<Response> {
  const body = Option.getOrUndefined(decodeBody(await request.text()));

  if (body === undefined) return new Response(null, { status: 400 });

  const result = await pollSignIn(process.env, fetch, body.deviceCode);

  if (result.status === "pending") return new Response(null, { status: 202 });

  if (result.status === "denied") return new Response(null, { status: 404 });

  (await cookies()).set(SESSION_COOKIE, result.token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/telemetry",
    maxAge: SESSION_MAX_AGE_S,
  });

  return new Response(null, { status: 204 });
}
