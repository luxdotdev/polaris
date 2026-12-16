import { createFeedbackDigestRoute } from "./_lib/handler";

export const runtime = "nodejs";

export const GET = createFeedbackDigestRoute(process.env);
