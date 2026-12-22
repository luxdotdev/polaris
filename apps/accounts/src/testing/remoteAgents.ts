import { createMcpProtectedRequestHandler } from "@better-auth/mcp";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { CookieJar } from "./harness.ts";

// From the ENG-1184 spike, docs/research/remote-agents-oauth.

/** Claude's connector, as published at its `client_id` URL (fetched 2026-12-05). */
export const CLAUDE_CONNECTOR = {
  client_id: "https://claude.ai/oauth/mcp-oauth-client-metadata",
  client_name: "Claude",
  client_uri: "https://claude.ai",
  redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
  grant_types: [
    "authorization_code",
    "refresh_token",
    "urn:ietf:params:oauth:grant-type:jwt-bearer",
  ],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
} as const;

/** An agent built on the MCP TypeScript SDK that hosts its own metadata document. */
export const SDK_CLIENT = {
  client_id: "https://agent.example.dev/oauth/client.json",
  client_name: "Example agent",
  client_uri: "https://agent.example.dev",
  redirect_uris: ["https://agent.example.dev/callback"],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
} as const;

const DOCUMENTS: ReadonlyArray<{ readonly client_id: string }> = [CLAUDE_CONNECTOR, SDK_CLIENT];

/** The public internet as the Account Server sees it: each client's metadata document. */
export const fakeInternet = () => {
  const fetched: Array<string> = [];

  const fetchClientMetadata = async (input: Request | string | URL) => {
    const url = input instanceof Request ? input.url : input.toString();
    fetched.push(url);
    const document = DOCUMENTS.find((d) => d.client_id === url);

    return document === undefined
      ? new Response("not found", { status: 404 })
      : Response.json(document, { headers: { "cache-control": "public, max-age=300" } });
  };

  return { fetched, fetchClientMetadata };
};

/** What the SDK client saved during its sign-in. */
export interface ProviderState {
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  verifier?: string;
  authorizationUrl?: string;
}

/** The MCP SDK's `OAuthClientProvider`, in memory, as a CIMD client named by `SDK_CLIENT`. */
export const memoryProvider = () => {
  const state: ProviderState = {};

  const [redirectUrl] = SDK_CLIENT.redirect_uris;

  const provider: OAuthClientProvider = {
    redirectUrl,
    clientMetadataUrl: SDK_CLIENT.client_id,
    clientMetadata: {
      client_name: SDK_CLIENT.client_name,
      redirect_uris: [redirectUrl],
      grant_types: [...SDK_CLIENT.grant_types],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    clientInformation: () => state.client,
    saveClientInformation: (client) => {
      state.client = client;
    },
    tokens: () => state.tokens,
    saveTokens: (tokens) => {
      state.tokens = tokens;
    },
    redirectToAuthorization: (url) => {
      state.authorizationUrl = url.toString();
    },
    saveCodeVerifier: (verifier) => {
      state.verifier = verifier;
    },
    codeVerifier: () => state.verifier ?? "",
  };

  return { provider, state };
};

/**
 * A stand-in Polaris Gateway on its own origin: stateless JSON Streamable HTTP at `/mcp`, its
 * RFC 9728 document, and a `whoami` tool naming the token's person and client.
 */
export const startFakeGateway = () => {
  let handle: (request: Request) => Promise<Response> = async () =>
    new Response(null, { status: 503 });

  const http = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => handle(request),
  });

  const resource = `http://127.0.0.1:${http.port}/mcp`;

  /** Trusts `issuer` for tokens bound to this gateway that hold `scope`. */
  const trust = (issuer: string, scope: string) => {
    const metadata = { resource, authorization_servers: [issuer], scopes_supported: [scope] };

    const mcp = createMcpProtectedRequestHandler(
      {
        issuer,
        audience: resource,
        jwksUrl: `${issuer}/api/auth/jwks`,
        requiredScopes: [scope],
        challengeScopes: [scope, "offline_access"],
      },
      async (request, claims) => {
        const server = new McpServer({ name: "fake-gateway", version: "0.0.0" });

        server.registerTool("whoami", { description: "Whose token this is." }, () => ({
          content: [
            { type: "text", text: JSON.stringify({ sub: claims.sub, azp: claims["azp"] }) },
          ],
        }));

        const transport = new WebStandardStreamableHTTPServerTransport({
          enableJsonResponse: true,
        });

        await server.connect(transport);

        return transport.handleRequest(request);
      }
    );

    handle = async (request) => {
      const path = new URL(request.url).pathname;

      if (path.startsWith("/.well-known/oauth-protected-resource")) return Response.json(metadata);

      return path === "/mcp" ? mcp(request) : new Response("not found", { status: 404 });
    };
  };

  return { resource, trust, stop: () => http.stop(true) };
};

/**
 * The person's browser: follows redirects between the Account Server and GitHub, keeps the
 * Account Server's cookies, and stops at a page or at a redirect anywhere else.
 */
export const personBrowser = (accounts: string, github: string, jar = new CookieJar()) => {
  const follow = async (start: string, first: RequestInit = {}) => {
    let url = start;
    let init = first;

    for (let hop = 0; hop < 12; hop++) {
      const headers = new Headers(init.headers);
      // Better Auth resumes an authorization after GitHub only for a browser asking for HTML.
      headers.set("accept", "text/html");

      if (url.startsWith(accounts)) headers.set("cookie", jar.header());
      const response = await fetch(url, { ...init, headers, redirect: "manual" });

      if (url.startsWith(accounts)) jar.keep(response);
      const location = response.headers.get("location");

      if (response.status < 300 || response.status >= 400 || location === null)
        return { url, response };
      url = new URL(location, url).toString();
      init = {};

      if (!url.startsWith(accounts) && !url.startsWith(github)) return { url, response };
    }

    throw new Error(`too many redirects from ${start}`);
  };

  /** Opens an authorization URL; answers the consent page with `answer` when one is shown. */
  const authorize = async (authorizationUrl: string, answer: "accept" | "deny" = "accept") => {
    const landed = await follow(authorizationUrl);

    if (new URL(landed.url).pathname !== "/oauth/consent") return { ...landed, consentPage: null };
    const consentPage = await landed.response.text();

    const answered = await follow(landed.url, {
      method: "POST",
      headers: { origin: accounts, "content-type": "application/x-www-form-urlencoded" },
      body: `action=${answer}`,
    });

    return { ...answered, consentPage };
  };

  /** Posts a form as a page on the Account Server does. */
  const submit = (path: string, form: string, origin = accounts) =>
    follow(`${accounts}${path}`, {
      method: "POST",
      headers: { origin, "content-type": "application/x-www-form-urlencoded" },
      body: form,
    });

  return { follow, authorize, submit, jar };
};
