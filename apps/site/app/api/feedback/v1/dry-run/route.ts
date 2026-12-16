import { dryRun } from "../_lib/runtime";

export const GET = (request: Request) => dryRun.challenge(request);

export const POST = (request: Request) => dryRun.feedback(request);
