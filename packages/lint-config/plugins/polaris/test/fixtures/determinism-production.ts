import { expect } from "bun:test";

const started = Date.now();
expect(Date.now() - started).toBeLessThan(10);
Math.random();
fetch("https://example.org");
Bun.serve({ port: 1234, fetch: handler });
process.env.APP_MODE = "production";
