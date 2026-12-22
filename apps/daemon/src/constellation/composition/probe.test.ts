import { expect, test } from "bun:test";
import { Effect } from "effect";
import { probeEndpoint } from "./provider.ts";

const origin = "http://mcp.invalid";

test("the MCP probe answers true for an HTTP refusal and false for a connection refusal", async () => {
  const live = await Effect.runPromise(
    probeEndpoint(origin, (url, request) => {
      expect(url).toBe(`${origin}/mcp/${"0".repeat(64)}`);
      expect(request.method).toBe("POST");
      expect(new Headers(request.headers).get("content-type")).toBe("application/json");
      expect(request.body).toBe("{}");

      return Promise.resolve(new Response(null, { status: 401 }));
    })
  );

  expect(live).toBe(true);
  expect(
    await Effect.runPromise(
      probeEndpoint(origin, () => Promise.reject(new TypeError("connection refused")))
    )
  ).toBe(false);
});
