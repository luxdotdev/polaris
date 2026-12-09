/**
 * The admin gate for the internal telemetry dashboards (ENG-1389): a Polaris Cloud session token,
 * checked against the Account Server's `/v1/me`, whose person is on `TELEMETRY_ADMIN_PERSON_IDS`.
 */
import { Option, Schema } from "effect";

export const SESSION_COOKIE = "polaris_telemetry_session";

export const POLARIS_CLOUD_ISSUER = "https://auth.polaris.lux.dev";

/** A week, as long as an Account Server session lasts unused. */
export const SESSION_MAX_AGE_S = 7 * 24 * 60 * 60;

export interface Admin {
  readonly personId: string;
  readonly login: string;
}

export type AdminEnv = Readonly<Record<string, string | undefined>>;

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

const Me = Schema.Struct({ personId: Schema.String, login: Schema.String });

const decodeMe = Schema.decodeUnknownOption(Schema.fromJsonString(Me));

/** Person IDs, never logins: a GitHub login can be renamed and claimed by someone else. */
export const parseAllowlist = (raw: string | undefined): ReadonlySet<string> =>
  new Set((raw ?? "").split(/[\s,]+/).filter((id) => id !== ""));

export const issuerOf = (env: AdminEnv): string =>
  (env.TELEMETRY_ACCOUNT_ISSUER ?? POLARIS_CLOUD_ISSUER).replace(/\/+$/, "");

/** The person behind `token` when they are on the allowlist; null for anyone else or any failure. */
export async function authorize(input: {
  readonly token: string | undefined;
  readonly env: AdminEnv;
  readonly fetch: Fetcher;
}): Promise<Admin | null> {
  const allowlist = parseAllowlist(input.env.TELEMETRY_ADMIN_PERSON_IDS);

  if (input.token === undefined || input.token === "" || allowlist.size === 0) return null;

  let response: Response;

  try {
    response = await input.fetch(`${issuerOf(input.env)}/v1/me`, {
      headers: { Authorization: `Bearer ${input.token}` },
      cache: "no-store",
    });
  } catch {
    return null;
  }

  if (!response.ok) return null;

  const me = Option.getOrUndefined(decodeMe(await response.text()));

  if (me === undefined || !allowlist.has(me.personId)) return null;

  return { personId: me.personId, login: me.login };
}

/** Development builds may skip sign-in with `TELEMETRY_DEV_ADMIN=1`; production never does. */
export const devAdmin = (env: AdminEnv): Admin | null =>
  env.NODE_ENV !== "production" && env.TELEMETRY_DEV_ADMIN === "1"
    ? { personId: "dev", login: "dev" }
    : null;
