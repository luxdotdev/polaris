import { apiNotFound } from "../../../lib/api-error";

// Any /api path without a route of its own answers JSON, not the HTML 404 page.
export const GET = apiNotFound;

export const HEAD = apiNotFound;

export const POST = apiNotFound;

export const PUT = apiNotFound;

export const PATCH = apiNotFound;

export const DELETE = apiNotFound;

export const OPTIONS = apiNotFound;
