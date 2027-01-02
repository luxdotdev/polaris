import { protectedResource } from "../../../../../api/telemetry/mcp/_lib/access";

// Whether it answers depends on the deployment's environment, so it is never prerendered.
export const dynamic = "force-dynamic";

export const GET = () => protectedResource(process.env);
