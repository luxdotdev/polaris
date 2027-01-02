/** The Model catalogue this deployment's ingest accepts, for Daemons to fold by (ADR 0172). */
import { TELEMETRY_MODEL_CATALOGUE } from "@polaris/telemetry";

export const dynamic = "force-static";

export const GET = () =>
  Response.json(
    { models: TELEMETRY_MODEL_CATALOGUE },
    { headers: { "cache-control": "public, max-age=3600" } }
  );
