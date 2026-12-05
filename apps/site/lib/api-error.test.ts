import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { GET as unknownApi, POST as unknownApiPost } from "../app/api/[...path]/route";
import { createDaemonRoutes } from "../app/api/daemon/_lib/index.ts";
import { createReleaseRoutes } from "../app/api/update/_lib/index.ts";
import { createWindowsRoutes } from "../app/api/update/_lib/windows.ts";
import { openApiDocument } from "./agents/openapi";
import { ApiErrorBody } from "./api-error";

const quiet = {
  log: { env: {}, schedule: () => {}, emit: async () => {} },
  analytics: { schedule: () => {}, track: async () => {} },
};

const failing = async () => {
  throw new Error("GitHub is down");
};

const release = createReleaseRoutes({ latest: failing, ...quiet });

const windows = createWindowsRoutes({ latest: failing, ...quiet });

const daemon = createDaemonRoutes(quiet);

const at = (url: string) => new Request(`https://polaris.lux.dev${url}`);

const params = <T>(value: T) => ({ params: Promise.resolve(value) });

const documentedCodes: readonly string[] =
  openApiDocument().components.schemas.ApiError.properties.code.enum;

const cases: Array<[string, () => Promise<Response> | Response, number, string]> = [
  [
    "a malformed update version",
    () => release.update(at("/"), params({ version: "v1" })),
    400,
    "invalid_version",
  ],
  [
    "an unknown channel",
    () => release.update(at("/?channel=beta"), params({ version: "1.0.0" })),
    400,
    "invalid_channel",
  ],
  [
    "GitHub failing on an update check",
    () => release.update(at("/"), params({ version: "1.0.0" })),
    503,
    "release_unavailable",
  ],
  [
    "a malformed Windows version",
    () => windows.releases("x64")(at("/"), params({ version: "x" })),
    400,
    "invalid_version",
  ],
  [
    "an unknown Windows arch",
    () => windows.download(at("/download/windows?arch=mips"), params({})),
    400,
    "invalid_arch",
  ],
  [
    "an unknown daemon platform",
    () => daemon.download(at("/"), params({ version: "1.0.0", platform: "beos" })),
    404,
    "unknown_platform",
  ],
  [
    "a dev daemon",
    () => daemon.download(at("/"), params({ version: "1.0.0-dev.3", platform: "linux-x64" })),
    404,
    "unreleased_version",
  ],
  ["an unknown /api path", () => unknownApi(), 404, "not_found"],
  ["a POST to an unknown /api path", () => unknownApiPost(), 404, "not_found"],
];

describe("API errors are JSON an agent can act on", () => {
  test.each(cases)("%s", async (_name, call, status, code) => {
    const response = await call();
    const body = Schema.decodeUnknownSync(ApiErrorBody)(await response.json());

    expect(response.status).toBe(status);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(body).toMatchObject({ code, docs: "https://polaris.lux.dev/openapi.json" });
    expect(body.error.length).toBeGreaterThan(10);
    expect(body.fix.length).toBeGreaterThan(10);
    expect(documentedCodes).toContain(code);
  });

  test("a 503 says when to retry", async () => {
    const response = await release.update(at("/"), params({ version: "1.0.0" }));

    expect(response.headers.get("retry-after")).toBe("60");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
