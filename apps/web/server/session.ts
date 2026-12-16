import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { Schema } from "effect";
import { type NextRequest, NextResponse } from "next/server";
import type { Settings } from "./config.ts";

export const cookie = { path: "/", secure: true, httpOnly: true, sameSite: "strict" } as const;

export const lifetime = 30 * 24 * 3600;

export const account = "__Host-polaris-account";

export const handleCookie = "__Host-polaris-handle";

export const generation = "__Host-polaris-generation";

export const clear = (response: NextResponse, name: string) => {
  response.cookies.set(name, "", { ...cookie, maxAge: 0 });
};

// A commit already on the wire cannot overwrite another sign-in, even on another BFF instance.
export const namesFor = (scope: string) => ({
  access: `__Host-polaris-access-${scope}`,
  refresh: `__Host-polaris-refresh-${scope}`,
  id: `__Host-polaris-id-${scope}`,
  ceremony: `__Host-polaris-ceremony-${scope}`,
});

export const scopeOf = (nonce: string, key: string, handle: string) =>
  createHash("sha256")
    .update(JSON.stringify([nonce, key, handle]))
    .digest("base64url");

export const sessionOf = (request: NextRequest) => {
  const nonce = request.cookies.get(generation)?.value;
  const key = request.cookies.get(account)?.value;
  const handle = request.cookies.get(handleCookie)?.value;

  if (!nonce || !key || !handle) return null;
  const scope = scopeOf(nonce, key, handle);
  const names = namesFor(scope);
  const refresh = request.cookies.get(names.refresh)?.value;

  if (!refresh) return null;

  return { key, handle, scope, names, refresh };
};

export type SignIn = NonNullable<ReturnType<typeof sessionOf>>;

const Rotation = Schema.Struct({
  access_token: Schema.NonEmptyString,
  refresh_token: Schema.NonEmptyString,
  id_token: Schema.NonEmptyString,
  expires_in: Schema.Number,
});

export type Rotation = typeof Rotation.Type;

export const setTokens = (response: NextResponse, scope: string, tokens: Rotation) => {
  const names = namesFor(scope);
  response.cookies.set(names.id, tokens.id_token, { ...cookie, maxAge: lifetime });
  response.cookies.set(names.refresh, tokens.refresh_token, { ...cookie, maxAge: lifetime });
  response.cookies.set(names.access, tokens.access_token, {
    ...cookie,
    maxAge: Math.max(0, Math.min(tokens.expires_in, 900) - 30),
  });
};

const Update = Schema.Struct({
  until: Schema.Number,
  tokens: Schema.optionalKey(Rotation),
  clearAccess: Schema.Boolean,
  clearCeremony: Schema.Boolean,
});

const decodeUpdate = Schema.decodeUnknownSync(Schema.fromJsonString(Update));

// The receipt is opaque to the page and usable only with the original HttpOnly refresh cookie.
const keyFor = (config: Settings, session: SignIn) => {
  if (!config.secret) throw new Error("WEB_APP_CLIENT_SECRET is required");

  return Buffer.from(
    hkdfSync("sha256", config.secret, session.refresh, `polaris-web-update:${session.scope}`, 32)
  );
};

export const stage = (
  config: Settings,
  session: SignIn,
  response: NextResponse,
  tokens: Rotation | undefined,
  clearCeremony: boolean
) => {
  response.headers.set("x-polaris-session", session.scope);
  const clearAccess = response.status === 401;

  if (!tokens && !clearAccess && !clearCeremony) return response;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor(config, session), iv);
  const update = JSON.stringify({ tokens, clearAccess, clearCeremony, until: Date.now() + 60_000 });
  const receipt = Buffer.concat([iv, cipher.update(update), cipher.final(), cipher.getAuthTag()]);
  response.headers.set("x-polaris-update", receipt.toString("base64url"));

  return response;
};

const decodeCheck = Schema.decodeUnknownSync(
  Schema.Struct({
    generation: Schema.optionalKey(Schema.NonEmptyString),
    update: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(16384))),
  })
);

/** A fresh POST observes the browser's current cookies, not the snapshot before the upstream call. */
export const confirm = async (config: Settings, request: NextRequest, session: SignIn) => {
  const refused = () => new NextResponse(null, { status: 401 });

  try {
    const { generation: expected, update } = decodeCheck(await request.json());

    if (expected !== undefined && expected !== session.scope) return refused();

    const response = new NextResponse(null, {
      status: 204,
      headers: { "x-polaris-session": session.scope },
    });

    if (!update) return response;
    const bytes = Buffer.from(update, "base64url");

    const decipher = createDecipheriv(
      "aes-256-gcm",
      keyFor(config, session),
      bytes.subarray(0, 12)
    );

    decipher.setAuthTag(bytes.subarray(-16));
    const data = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
    const changes = decodeUpdate(data.toString());

    if (changes.until <= Date.now()) return refused();

    if (changes.tokens) setTokens(response, session.scope, changes.tokens);

    if (changes.clearAccess) clear(response, session.names.access);

    if (changes.clearCeremony) clear(response, session.names.ceremony);

    return response;
  } catch {
    return refused();
  }
};
