import { Schema } from "effect";

/** The JSON body every `/api` route and download route sends with a 4xx or 5xx (ApiError in /openapi.json). */
export const ApiErrorBody = Schema.Struct({
  /** What went wrong, in a sentence a person or an agent can act on. */
  error: Schema.String,
  /** A stable, machine-readable reason, such as `invalid_version`. */
  code: Schema.String,
  /** What to change before trying again. */
  fix: Schema.String,
  /** The OpenAPI description of every public endpoint. */
  docs: Schema.String,
});

export type ApiErrorBody = typeof ApiErrorBody.Type;

export const OPENAPI_URL = "https://polaris.lux.dev/openapi.json";

export type ApiErrorInit = {
  readonly status: number;
  readonly code: string;
  readonly error: string;
  readonly fix: string;
  readonly headers?: HeadersInit;
};

/** A JSON error response with `no-store` caching unless `headers` says otherwise. */
export function apiError(init: ApiErrorInit): Response {
  const body: ApiErrorBody = {
    error: init.error,
    code: init.code,
    fix: init.fix,
    docs: OPENAPI_URL,
  };

  const headers = new Headers({ "Cache-Control": "no-store" });

  for (const [key, value] of new Headers(init.headers)) headers.set(key, value);

  return Response.json(body, { status: init.status, headers });
}

export const invalidVersion = () =>
  apiError({
    status: 400,
    code: "invalid_version",
    error: "Use a valid semantic version.",
    fix: "Pass the version without a `v` prefix, such as 0.12.3 or 0.13.0-nightly.20261201.",
  });

export const releaseUnavailable = () =>
  apiError({
    status: 503,
    code: "release_unavailable",
    error: "The latest release is unavailable. Try again shortly.",
    fix: "Retry after the number of seconds in Retry-After.",
    headers: { "Retry-After": "60" },
  });

export const apiNotFound = () =>
  apiError({
    status: 404,
    code: "not_found",
    error: "There is no API endpoint at this path.",
    fix: `See ${OPENAPI_URL} for every public endpoint.`,
  });
