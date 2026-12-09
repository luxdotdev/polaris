/**
 * Sign-in for the dashboards through the Account Server's device flow (apps/accounts/README.md):
 * the browser shows a code, the admin approves it on Polaris Cloud, and only an allowlisted person's
 * session token becomes the dashboards' cookie.
 */
import { Option, Schema } from "effect";
import { authorize, issuerOf, type Admin, type AdminEnv, type Fetcher } from "./admin";

/** The device flow's `client_id`; the Account Server doesn't restrict it. */
export const DEVICE_CLIENT_ID = "polaris-site-telemetry";

const DeviceCode = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verification_uri_complete: Schema.String,
  expires_in: Schema.Number,
  interval: Schema.optionalKey(Schema.Number),
});

const DeviceToken = Schema.Struct({ access_token: Schema.String });

const DeviceError = Schema.Struct({ error: Schema.String });

export const PollBody = Schema.Struct({ deviceCode: Schema.String.check(Schema.isMaxLength(512)) });

export interface StartedSignIn {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly expiresIn: number;
  readonly interval: number;
}

export type PollResult =
  | { readonly status: "pending" }
  | { readonly status: "admin"; readonly token: string; readonly admin: Admin }
  | { readonly status: "denied" };

const post = (fetcher: Fetcher, url: string, body: Readonly<Record<string, string>>) =>
  fetcher(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });

export async function startSignIn(env: AdminEnv, fetcher: Fetcher): Promise<StartedSignIn | null> {
  const response = await post(fetcher, `${issuerOf(env)}/api/auth/device/code`, {
    client_id: DEVICE_CLIENT_ID,
  }).catch(() => null);

  if (response === null || !response.ok) return null;

  const body = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.fromJsonString(DeviceCode))(await response.text())
  );

  if (body === undefined) return null;

  return {
    deviceCode: body.device_code,
    userCode: body.user_code,
    verificationUri: body.verification_uri_complete,
    expiresIn: body.expires_in,
    interval: Math.max(5, body.interval ?? 5),
  };
}

/** Pending while unapproved; a session token only for an allowlisted person, else denied. */
export async function pollSignIn(
  env: AdminEnv,
  fetcher: Fetcher,
  deviceCode: string
): Promise<PollResult> {
  const response = await post(fetcher, `${issuerOf(env)}/api/auth/device/token`, {
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    device_code: deviceCode,
    client_id: DEVICE_CLIENT_ID,
  }).catch(() => null);

  if (response === null) return { status: "pending" };

  const text = await response.text();

  if (!response.ok) {
    const error = Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.fromJsonString(DeviceError))(text)
    )?.error;

    return error === "authorization_pending" || error === "slow_down"
      ? { status: "pending" }
      : { status: "denied" };
  }

  const token = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.fromJsonString(DeviceToken))(text)
  )?.access_token;

  const admin = await authorize({ token, env, fetch: fetcher });

  if (token === undefined || admin === null) return { status: "denied" };

  return { status: "admin", token, admin };
}
