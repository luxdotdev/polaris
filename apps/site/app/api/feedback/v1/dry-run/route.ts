import { routes } from "../_lib/ingest";

export const POST = (request: Request) => routes(null).feedback(request);
