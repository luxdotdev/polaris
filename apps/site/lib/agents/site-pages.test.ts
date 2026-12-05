import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { sitePages } from "../../components/site-pages";
import { downloadMarkdown, llmsTxt, sitePageMarkdown, sitePageUrl } from "./content";
import { homeJsonLd, organization } from "./json-ld";

const root = join(import.meta.dirname, "../..");

describe("about, contact and privacy", () => {
  // Agents treat a trust page under 500 characters as missing.
  test.each(sitePages.map((page) => page.slug))(
    "%s has 500+ characters of prose and no JSX",
    async (slug) => {
      const markdown = (await sitePageMarkdown(slug, root)) ?? "";
      const prose = markdown.replace(/\]\([^)]*\)/g, "]");

      expect(markdown).toStartWith("# ");
      expect(prose.length).toBeGreaterThan(500);
      expect(prose).not.toMatch(/<\/?[A-Z][A-Za-z]*[\s/>]/);
    }
  );

  test("an unknown slug has no page", async () => {
    expect(await sitePageMarkdown("terms", root)).toBeUndefined();
  });

  test("contact names a way to reach a person", async () => {
    expect(await sitePageMarkdown("contact", root)).toContain("mailto:security@lux.dev");
  });

  test("llms.txt links each of them, the OpenAPI document and the tool references", () => {
    const text = llmsTxt();

    for (const page of sitePages) expect(text).toContain(`(${sitePageUrl(page.slug)}.md)`);
    expect(text).toContain("(https://polaris.lux.dev/openapi.json)");
    expect(text).toContain("[Polaris CLI reference](https://polaris.lux.dev/docs/cli.md)");
    expect(text).toContain(
      "[Polaris MCP reference](https://polaris.lux.dev/docs/mcp-reference.md)"
    );
  });
});

describe("downloads for agents", () => {
  test.each(["mac", "windows"])("%s answers a short page that names the releases", (os) => {
    const markdown = downloadMarkdown(os) ?? "";

    expect(markdown).toStartWith("# Download Polaris for ");
    expect(markdown).toContain("https://github.com/luxdotdev/polaris/releases");
    expect(markdown.length).toBeLessThan(2_000);
  });

  test("any other platform has none", () => {
    expect(downloadMarkdown("linux")).toBeUndefined();
  });
});

describe("the organization in the home page's JSON-LD", () => {
  test("has a postal address that the contact page shows too", async () => {
    const { address } = organization;
    const contact = (await sitePageMarkdown("contact", root)) ?? "";

    expect(address["@type"]).toBe("PostalAddress");
    expect(contact).toContain(
      `${address.streetAddress}, ${address.addressLocality}, ${address.addressRegion} ${address.postalCode}`
    );
  });

  test("has a contact point with an email and one for support", () => {
    expect(homeJsonLd()["@graph"]).toContain(organization);
    expect(organization.contactPoint.map((point) => point.contactType)).toEqual([
      "customer support",
      "security",
    ]);
    expect(organization.contactPoint.find((point) => point.email)?.email).toBe("security@lux.dev");
  });
});
