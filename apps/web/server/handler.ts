import { WebAppHostListing } from "@polaris/protocol";
import { Option, Schema } from "effect";
import { type NextRequest, NextResponse } from "next/server";
import { requestAccount, type Settings } from "./config.ts";
import {
  handleCookie,
  access,
  accessToken,
  account,
  callback,
  ceremony,
  clear,
  login,
  logout,
} from "./oidc.ts";

const empty = (status: number) => new NextResponse(null, { status });

const decodeDevice = Schema.decodeUnknownOption(
  Schema.Struct({
    account: Schema.NonEmptyString,
    noiseKey: Schema.String.check(Schema.isPattern(/^[\w-]{43}$/)),
    relayAddress: Schema.String.check(Schema.isPattern(/^[\w-]{22}$/)),
    deviceName: Schema.NonEmptyString.check(Schema.isMaxLength(100)),
  })
);

const Statement = Schema.Struct({ jwt: Schema.NonEmptyString, expiresAt: Schema.String });

const decodeRegistered = Schema.decodeUnknownSync(Schema.Struct({ statement: Statement }));

const decodeStatement = Schema.decodeUnknownSync(Statement);

const passkeyRequired = Schema.is(Schema.Struct({ _tag: Schema.Literal("PasskeyRequired") }));

const statement = async (
  config: Settings,
  request: NextRequest,
  key: string,
  authorization: string
) => {
  const input = Option.getOrNull(decodeDevice(await request.json()));

  if (!input) return empty(400);

  if (input.account !== key) return empty(401);
  const { noiseKey, relayAddress, deviceName } = input;
  const register = request.cookies.has(ceremony);

  const upstream = await requestAccount(
    config,
    `${config.issuer}/v1/web-app/${register ? "browsers" : "statements"}`,
    {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify(register ? { noiseKey, relayAddress, deviceName } : { noiseKey }),
    }
  );

  if (upstream.status === 401) return empty(401);

  if (!register && upstream.status === 404) return empty(403);

  if (upstream.status === 403 && passkeyRequired(await upstream.json())) return empty(403);

  if (!upstream.ok) return empty(502);
  const data: unknown = await upstream.json();

  const response = NextResponse.json(
    register ? decodeRegistered(data).statement : decodeStatement(data)
  );

  if (register) clear(response, ceremony);

  return response;
};

const decodeHosts = Schema.decodeUnknownSync(Schema.Array(WebAppHostListing));

const hosts = async (config: Settings, key: string, authorization: string, handle: string) => {
  const upstream = await requestAccount(config, `${config.issuer}/v1/hosts`, {
    headers: { authorization },
  });

  if (!upstream.ok) return empty(upstream.status === 401 ? 401 : 502);

  return NextResponse.json({ account: key, handle, hosts: decodeHosts(await upstream.json()) });
};

const serve = async (config: Settings, request: NextRequest) => {
  const path = request.nextUrl.pathname;

  if (request.method === "GET" && path === "/api/auth/callback") return callback(config, request);

  if (request.method === "GET" && path === "/api/auth/login") {
    if (request.headers.get("sec-fetch-site") !== "same-origin") return empty(403);

    return login(config);
  }

  if (
    request.method !== "POST" ||
    request.headers.get("origin") !== config.app ||
    request.headers.get("content-type") !== "application/json"
  )
    return empty(403);

  if (path === "/api/auth/logout") return logout(config, request);

  if (path !== "/api/auth/hosts" && path !== "/api/auth/statement") return empty(404);
  const key = request.cookies.get(account)?.value;
  const handle = request.cookies.get(handleCookie)?.value;

  if (!key || !handle) return empty(401);
  const token = await accessToken(config, request);

  if (!token) return empty(401);
  const authorization = `Bearer ${token.bearer}`;

  // Commit a rotated refresh token even if the following Account Server request failed.
  const response = await (
    path === "/api/auth/hosts"
      ? hosts(config, key, authorization, handle)
      : statement(config, request, key, authorization)
  ).catch(() => empty(502));

  token.commit(response);

  if (response.status === 401) clear(response, access);

  return response;
};

export const handle = async (config: Settings, request: NextRequest) => {
  const response = await serve(config, request).catch(() => empty(502));
  response.headers.set("cache-control", "private, no-store");
  response.headers.set("referrer-policy", "no-referrer");
  response.headers.set("x-content-type-options", "nosniff");

  return response;
};
