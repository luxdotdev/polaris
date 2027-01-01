import { withWideEvent } from "../../../../lib/log";
import { adminStore } from "../../../../lib/telemetry/adminStore";
import { sourcesFromEnv } from "../../../(internal)/telemetry/_lib/sources";
import { telemetryMcp } from "./_lib/handler";

export const runtime = "nodejs";

const handler = withWideEvent("/api/telemetry/mcp", (request, event) =>
  telemetryMcp(
    request,
    {
      env: process.env,
      store: adminStore(process.env),
      sources: () => sourcesFromEnv(process.env, fetch),
      now: Date.now,
    },
    event
  )
);

export { handler as GET, handler as POST, handler as DELETE };
