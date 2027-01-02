/**
 * Shared Product Telemetry constants (ADR 0142, ENG-1382).
 */
export const TELEMETRY_SCHEMA_VERSION = 1 as const;

export const TELEMETRY_ORIGIN = "https://polaris.lux.dev";

export const TELEMETRY_CRASH_UPLOAD_URL = `${TELEMETRY_ORIGIN}/api/telemetry/v1/crashes`;

export const TELEMETRY_INGEST_URL = `${TELEMETRY_ORIGIN}/api/telemetry/v1/reports`;

export const TELEMETRY_REGISTER_URL = `${TELEMETRY_ORIGIN}/api/telemetry/v1/register`;

export const TELEMETRY_PROFILE_UPLOAD_PATH = "/api/telemetry/v1/profiles";

export const TELEMETRY_PROFILE_UPLOAD_URL = `${TELEMETRY_ORIGIN}${TELEMETRY_PROFILE_UPLOAD_PATH}`;

/** The current Model catalogue as JSON, which a Daemon folds by between releases (ADR 0172). */
export const TELEMETRY_MODELS_URL = `${TELEMETRY_ORIGIN}/api/telemetry/v1/models`;

/** Local queue cap while reports wait for notice dismissal or connectivity (ADR 0142). */
export const TELEMETRY_QUEUE_MAX_AGE_DAYS = 7;

export const TELEMETRY_QUEUE_MAX_AGE_MS = TELEMETRY_QUEUE_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;

export const TELEMETRY_QUEUE_MAX_BYTES = 1_048_576;

/** Maximum serialized size accepted for a single signed Telemetry Report envelope. */
export const TELEMETRY_MAX_REPORT_BYTES = 65_536;

/** Usage detail limit that leaves room for the v1 signed envelope at maximum field widths. */
export const TELEMETRY_MAX_USAGE_ENTRIES = 56;

/** Public /stats privacy floor: buckets used by fewer Hosts fold into "Other" (ADR 0142). */
export const TELEMETRY_MIN_PUBLIC_HOSTS = 25;

/** Retention windows documented in ADR 0142 and /docs/product-telemetry. */
export const TELEMETRY_RAW_RETENTION_DAYS = 90;

export const TELEMETRY_CRASH_RETENTION_DAYS = 30;

export const TELEMETRY_PROFILE_RETENTION_DAYS = 30;
