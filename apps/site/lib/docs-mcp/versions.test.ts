import { expect, test } from "bun:test";
import { historical, release } from "./fixtures";
import { createBundleResolver, DocsVersionError } from "./versions";

test("catalog refresh discovers new patches, deduplicates concurrent downloads and keeps tags immutable", async () => {
  let now = 0;
  let patch = "9";
  const requests: string[] = [];

  const resolve = createBundleResolver({
    now: () => now,
    latest: async () => historical("0.12.3").bundle,
    fetch: async (url) => {
      requests.push(url);

      if (url.includes("api.github.com")) return Response.json([release(`v0.11.${patch}`)]);

      return new Response(historical(`0.11.${patch}`).text);
    },
  });

  expect((await resolve()).version).toBe("0.12.3");
  expect(requests).toHaveLength(0);
  const [a, b] = await Promise.all([resolve("0.11"), resolve("0.11")]);
  expect(a).toBe(b);
  expect(requests).toHaveLength(2);
  patch = "10";
  expect((await resolve("0.11")).version).toBe("0.11.9");
  now = 300_001;
  expect((await resolve("0.11")).version).toBe("0.11.10");
  expect(requests).toHaveLength(4);
});

test("release discovery paginates and ignores unavailable assets and prereleases", async () => {
  const resolve = createBundleResolver({
    latest: async () => historical("0.12.3").bundle,
    fetch: async (url) => {
      if (url.endsWith("page=1"))
        return Response.json(
          Array.from({ length: 100 }, () => release("v0.12.0", { asset: false }))
        );

      if (url.endsWith("page=2")) return Response.json([release("v0.11.9")]);

      return new Response(historical().text);
    },
  });

  expect((await resolve("0.11")).version).toBe("0.11.9");
});

test.each(["network", "invalid", "mismatch"])(
  "failed %s bundle loads are evicted and retryable",
  async (failure) => {
    let broken = true;

    const resolve = createBundleResolver({
      latest: async () => historical("0.12.3").bundle,
      fetch: async (url) => {
        if (url.includes("api.github.com")) return Response.json([release("v0.11.9")]);

        if (broken) {
          if (failure === "network") return new Response(null, { status: 503 });

          return new Response(failure === "invalid" ? "{}" : historical("0.10.1").text);
        }

        return new Response(historical().text);
      },
    });

    let errorCode: string | undefined;

    try {
      await resolve("0.11");
    } catch (error) {
      if (error instanceof DocsVersionError) errorCode = error.code;
    }

    expect(errorCode).toBe("E-DOCS-UNAVAILABLE");
    broken = false;
    expect((await resolve("0.11")).version).toBe("0.11.9");
  }
);
