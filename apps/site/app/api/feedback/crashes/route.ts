import { createCrashCron } from "./_lib/runtime";

export const runtime = "nodejs";

export const GET = createCrashCron(process.env);
