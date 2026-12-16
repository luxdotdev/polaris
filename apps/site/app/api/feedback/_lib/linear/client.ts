import { Schema } from "effect";

const Token = Schema.Struct({
  access_token: Schema.NonEmptyString,
  expires_in: Schema.Int.check(Schema.isGreaterThan(0)),
});

const Envelope = Schema.Struct({
  data: Schema.optional(Schema.Unknown),
  errors: Schema.optional(
    Schema.Array(
      Schema.Struct({
        extensions: Schema.optional(Schema.Struct({ code: Schema.optional(Schema.String) })),
      })
    )
  ),
});

async function post(path: string, body: URLSearchParams | string, token?: string) {
  return fetch(`https://api.linear.app/${path}`, {
    method: "POST",
    headers: token ? { authorization: `Bearer ${token}`, "content-type": "application/json" } : {},
    body,
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
}

async function authorize() {
  const clientId = process.env.FEEDBACK_LINEAR_CLIENT_ID;
  const secret = process.env.FEEDBACK_LINEAR_CLIENT_SECRET;

  if (!clientId || !secret) throw new Error("Feedback Linear app not configured");

  const response = await post(
    "oauth/token",
    new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: secret,
      scope: "read,write",
    })
  );

  if (!response.ok) throw new Error("Linear app authorization failed");
  const token = Schema.decodeUnknownSync(Token)(await response.json());

  return { value: token.access_token, renewAt: Date.now() + token.expires_in * 1000 - 60_000 };
}

// Client credentials imply actor=app. Linear issues no refresh token for this grant.
let cached: Awaited<ReturnType<typeof authorize>> | undefined;

let pending: ReturnType<typeof authorize> | undefined;

async function accessToken() {
  if (cached && cached.renewAt > Date.now()) return cached;
  pending ??= authorize()
    .then((token) => (cached = token))
    .finally(() => {
      pending = undefined;
    });

  return pending;
}

export async function linear<T>(
  query: string,
  variables: Schema.JsonObject,
  schema: Schema.Decoder<T>
): Promise<T> {
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await accessToken();
      const response = await post("graphql", JSON.stringify({ query, variables }), token.value);

      const result =
        response.status === 401 ? null : Schema.decodeUnknownSync(Envelope)(await response.json());

      if (!result || result.errors?.some((e) => e.extensions?.code === "UNAUTHENTICATED")) {
        if (cached === token) cached = undefined;
        continue;
      }

      if (!response.ok || result.errors?.length) break;

      return Schema.decodeUnknownSync(schema)(result.data);
    }
  } catch {
    // Provider and decoder errors can contain request data. Never persist them in Workflow history.
  }

  throw new Error("Feedback Linear request failed");
}
