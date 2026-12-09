import { createTelemetryReleaseRefresh } from "../v1/_lib/runtime";

export const runtime = "nodejs";

export const GET = createTelemetryReleaseRefresh(process.env);
