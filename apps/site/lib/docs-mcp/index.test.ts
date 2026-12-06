import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { POST, GET, DELETE } from "../../app/docs/mcp/route";
import { createDocsHandler } from ".";
import { historical, release } from "./fixtures";
import { createBundleResolver } from "./versions";

async function connect(handler: (request: Request) => Promise<Response>) {
  const responses: {
    method: string;
    status: number;
    type: string | null;
    session: string | null;
  }[] = [];

  const client = new Client({ name: "docs-test", version: "1" });

  const transport = new StreamableHTTPClientTransport(new URL("https://polaris.lux.dev/docs/mcp"), {
    fetch: async (url, init) => {
      const request = new Request(url, init);
      const response = await handler(request);
      responses.push({
        method: request.method,
        status: response.status,
        type: response.headers.get("content-type"),
        session: response.headers.get("mcp-session-id"),
      });

      return response;
    },
  });

  // SAFETY: SDK 1.30.1's concrete transport declares sessionId as string | undefined; its own interface makes it optional.
  await client.connect(transport as Transport);

  return { client, responses };
}

test("route initializes, lists docs and answers latest through the MCP SDK without sessions or streams", async () => {
  const { client, responses } = await connect(POST);

  try {
    expect(client.getServerVersion()?.name).toBe("Polaris Docs");
    const catalog = await client.listTools();
    expect(catalog.tools.map((tool) => tool.name)).toEqual(["docs"]);
    expect(catalog.tools[0]?.inputSchema.properties).toHaveProperty("version");

    const answer = await client.callTool({
      name: "docs",
      arguments: { question: "How do I install Polaris?" },
    });

    expect(answer.isError).toBe(false);
    expect(JSON.stringify(answer.content)).toContain("Polaris docs");
    expect(JSON.stringify(answer.content)).toContain("https://polaris.lux.dev/docs/");
    expect(
      responses
        .filter((response) => response.method === "POST" && response.status === 200)
        .every(
          (response) => response.type?.includes("application/json") && response.session === null
        )
    ).toBe(true);

    for (const method of [GET, DELETE]) {
      const response = await method(
        new Request("https://polaris.lux.dev/docs/mcp", {
          method: method === GET ? "GET" : "DELETE",
        })
      );

      expect(response.status).toBe(405);
    }
  } finally {
    await client.close();
  }
});

test("SDK tools/call uses latest patch of a historical minor line and returns actionable errors", async () => {
  let downloads = 0;

  const resolve = createBundleResolver({
    latest: async () => historical("0.12.3").bundle,
    fetch: async (url) => {
      if (url.includes("api.github.com"))
        return Response.json([
          release("v0.11.2"),
          release("v0.11.9"),
          release("v0.11.10", { draft: true }),
          release("v0.11.11-rc.1", { prerelease: true }),
        ]);
      expect(url).toEndWith("/v0.11.9/docs-bundle.json");
      downloads++;

      return new Response(historical().text);
    },
  });

  const { client } = await connect(createDocsHandler(resolve));

  try {
    for (let i = 0; i < 2; i++) {
      const answer = await client.callTool({
        name: "docs",
        arguments: { version: "0.11", page: "setup" },
      });

      expect(answer.isError).toBe(false);
      expect(JSON.stringify(answer.content)).toContain("Polaris docs 0.11.9");
      expect(JSON.stringify(answer.content)).toContain("historical installer");
    }

    expect(downloads).toBe(1);

    for (const [args, code] of [
      [{ version: "8.2", page: "setup" }, "E-DOCS-VERSION"],
      [{ page: "unknown" }, "E-DOCS-PAGE"],
      [{ question: "setup", page: "setup" }, "E-DOCS-INPUT"],
    ] as const) {
      const answer = await client.callTool({ name: "docs", arguments: args });

      expect(answer.isError).toBe(true);
      expect(JSON.stringify(answer.content)).toContain(code);
      expect(JSON.stringify(answer.content)).toContain("Fix:");

      if (code === "E-DOCS-VERSION") expect(JSON.stringify(answer.content)).toContain("0.11");
    }
  } finally {
    await client.close();
  }
});

test("an input that fails to decode names each failing field, and the catalog never claims Offline", async () => {
  const { client } = await connect(POST);

  try {
    const description = (await client.listTools()).tools[0]?.description ?? "";

    expect(description).not.toContain("Offline");

    for (const [args, message] of [
      [{ question: 5 }, "Invalid input: question: Expected string."],
      [
        { question: "q", version: "x".repeat(81) },
        "version: Expected a value with a length of at most 80",
      ],
      [{ qustion: "setup" }, "qustion: not an input (the inputs are question, page and version)"],
    ] as const) {
      const answer = await client.callTool({ name: "docs", arguments: args });

      expect(answer.isError).toBe(true);
      expect(JSON.stringify(answer.structuredContent)).toContain('"code":"E-DOCS-INPUT"');
      expect(JSON.stringify(answer.content)).toContain(message);
    }
  } finally {
    await client.close();
  }
});
