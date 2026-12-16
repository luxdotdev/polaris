import { describe, expect, test } from "bun:test";
import { siteConfig as config } from "../next.config";

type Redirect = { source: string; destination: string; permanent: boolean };

const redirects = async (): Promise<Redirect[]> => {
  // SAFETY: the config under test defines `redirects` as an async list of redirect rules.
  const load = config.redirects as () => Promise<Redirect[]>;

  return load();
};

describe("/app redirect", () => {
  test("sends /app and /app/* permanently to the app origin, keeping the path", async () => {
    const rule = (await redirects()).find((r) => r.source.startsWith("/app"));

    expect(rule?.permanent).toBe(true);
    expect(rule?.source).toBe("/app/:path*");
    expect(rule?.destination).toBe("https://app.polaris.lux.dev/:path*");
  });
});
