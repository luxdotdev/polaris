import { live } from "./_lib/runtime";

export const GET = (request: Request) => live.challenge(request);

export const POST = (request: Request) => live.feedback(request);
