import type { NextRequest } from "next/server";
import { settings } from "../../../../config.ts";
import { handle } from "../../../../handler.ts";

export const GET = (request: NextRequest) => handle(settings(), request);

export const POST = GET;
