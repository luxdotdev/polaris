/**
 * Account Settings against the fake `/v1`, for looking and screenshots:
 * `bun apps/accounts/ui/preview.ts`, then `/account/devices?scenario=full&theme=light`, or a
 * fixed state from `screens.testing.ts` at `/screens/recover-waiting?theme=dark`.
 */
import { fakeApi, type Scenario } from "./fake.testing.ts";
import { accountUi, documentOf } from "./index.ts";
import { SCREENS } from "./screens.testing.ts";

const SCENARIOS: ReadonlyArray<Scenario> = [
  "full",
  "empty",
  "lone",
  "locked",
  "long",
  "failing",
  "signed-out",
  "loading",
  "refusing",
];

const apis = new Map<string, ReturnType<typeof fakeApi>>();

const scenarioOf = (request: Request): Scenario => {
  const cookie = /(?:^|; )scenario=([a-z-]+)/.exec(request.headers.get("cookie") ?? "")?.[1];

  return SCENARIOS.find((name) => name === cookie) ?? "full";
};

const server = Bun.serve({
  port: Number(process.env["PORT"] ?? 4318),
  fetch: async (request) => {
    const url = new URL(request.url);
    const asked = url.searchParams.get("scenario");

    if (asked !== null && url.pathname.startsWith("/account")) {
      apis.delete(asked);
      url.searchParams.delete("scenario");

      return new Response(null, {
        status: 302,
        headers: { location: url.pathname + url.search, "set-cookie": `scenario=${asked}; Path=/` },
      });
    }

    const fixed = url.pathname.startsWith("/screens/")
      ? SCREENS.get(url.pathname.slice("/screens/".length))
      : undefined;

    if (fixed !== undefined)
      return new Response(
        documentOf(url, fixed.page, fixed.server, fixed).replace(/<script[^>]*><\/script>/, ""),
        { headers: { "content-type": "text/html; charset=utf-8" } }
      );

    if (url.pathname.startsWith("/v1/")) {
      const scenario = scenarioOf(request);
      const api = apis.get(scenario) ?? fakeApi(scenario);

      apis.set(scenario, api);

      return api(request);
    }

    return (
      (await accountUi(request, { origin: "https://auth.polaris.lux.dev" })) ??
      new Response("Not Found", { status: 404 })
    );
  },
});

console.log(`Account Settings preview on ${server.url}account/devices`);
