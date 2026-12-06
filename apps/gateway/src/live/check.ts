#!/usr/bin/env bun
/**
 * The live check, as an MCP SDK client through the rig's public tunnel URLs: sign-in from the
 * 401, hosts, delegate, session wait, more work by delegate, the refusal for a session the user started,
 * and off. Needs a rig started with --fake-github, whose GitHub consents without a person.
 * On a rig started with --harness real it delegates one short read-only prompt instead, checks
 * the real transcript, and skips the more work and the user's session to spend little usage.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ProviderState } from "@polaris/accounts/src/testing/remoteAgents.ts";
import { personBrowser } from "@polaris/accounts/src/testing/remoteAgents.ts";
import { Schema } from "effect";
import { connectDesktop, startUserSession, turnOff } from "./desktop.ts";
import { readState, rigClient } from "./rig.ts";

const state = readState();

if (state.fakeGitHub === null)
  throw new Error("check.ts signs in by itself: start the rig with --fake-github.");

const fakeGitHub = state.fakeGitHub;

const resource = new URL(`${state.gateway}/mcp`);

const document = rigClient(state.gateway);

const provider = (saved: ProviderState): OAuthClientProvider => ({
  redirectUrl: document.redirect_uris[0],
  clientMetadataUrl: document.client_id,
  clientMetadata: {
    client_name: document.client_name,
    redirect_uris: [...document.redirect_uris],
    grant_types: [...document.grant_types],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  },
  clientInformation: () => saved.client,
  saveClientInformation: (client) => {
    saved.client = client;
  },
  tokens: () => saved.tokens,
  saveTokens: (tokens) => {
    saved.tokens = tokens;
  },
  redirectToAuthorization: (url) => {
    saved.authorizationUrl = url.toString();
  },
  saveCodeVerifier: (verifier) => {
    saved.verifier = verifier;
  },
  codeVerifier: () => saved.verifier ?? "",
});

let failures = 0;

const check = (label: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(ok ? `pass  ${label}` : `FAIL  ${label}\n${detail}\n`);
};

type Result = Awaited<ReturnType<Client["callTool"]>>;

const text = (result: Result) =>
  // SAFETY: the gateway answers every tool with text content only.
  (result.content as Array<{ text: string }>).map((part) => part.text).join("\n");

const signIn = async () => {
  const saved: ProviderState = {};
  const first = new StreamableHTTPClientTransport(resource, { authProvider: provider(saved) });

  const refused = await new Client({ name: "live-check", version: "0.0.0" }).connect(first).then(
    () => "connected",
    (error: Error) => error.constructor.name
  );

  check("the gateway's 401 starts sign-in", refused === "UnauthorizedError", refused);

  const back = await personBrowser(state.accounts, fakeGitHub).authorize(
    saved.authorizationUrl ?? ""
  );

  const code = new URL(back.url).searchParams.get("code");
  check("consent ends at the client's redirect with a code", code !== null, back.url);
  await first.finishAuth(code ?? "");

  const agent = new Client({ name: "live-check", version: "0.0.0" });
  await agent.connect(
    new StreamableHTTPClientTransport(resource, { authProvider: provider(saved) })
  );

  return agent;
};

const Delegated = Schema.Struct({ session: Schema.Struct({ name: Schema.String }) });

const Listed = Schema.Struct({
  hosts: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      online: Schema.Boolean,
      summary: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({
            sessions: Schema.Array(Schema.Struct({ name: Schema.String, yours: Schema.Boolean })),
          })
        )
      ),
    })
  ),
});

const sessionsOf = (result: Result) =>
  Schema.decodeUnknownSync(Listed)(result.structuredContent).hosts.flatMap(
    (host) => host.summary?.sessions ?? []
  );

const REAL_PROMPT = "In one sentence, what is the bug in src/redirect.ts? Don't change any files.";

/** Waits in 45 s calls until the real Harness's Turn ends, up to five minutes. */
const waitReal = async (agent: Client, name: string) => {
  for (let call = 0; ; call++) {
    const waited = await agent.callTool({
      name: "session",
      arguments: { session: name, wait: 45 },
    });

    const body = text(waited);

    if (!body.includes("is still Working") || call >= 6) return body;
  }
};

const realTurn = async (agent: Client) => {
  const delegated = await agent.callTool({
    name: "delegate",
    arguments: { workspace: "polaris", prompt: REAL_PROMPT, worktree: false },
  });

  check("delegate starts a real session", delegated.isError !== true, text(delegated));
  const { name } = Schema.decodeUnknownSync(Delegated)(delegated.structuredContent).session;
  const body = await waitReal(agent, name);
  console.log(`
${body}
`);
  const answer = body.slice(body.indexOf(REAL_PROMPT) + REAL_PROMPT.length);

  check(
    "the real Harness answers about the redirect",
    body.includes("is Idle") && /redirect|\/\/|protocol-relative/i.test(answer),
    body
  );

  return name;
};

type Desktop = Awaited<ReturnType<typeof connectDesktop>>;

const scriptedTurns = async (agent: Client, desktop: Desktop) => {
  const delegated = await agent.callTool({
    name: "delegate",
    arguments: { workspace: "polaris", prompt: "Fix the redirect", worktree: false },
  });

  check("delegate starts a session", delegated.isError !== true, text(delegated));
  const { name } = Schema.decodeUnknownSync(Delegated)(delegated.structuredContent).session;

  const waited = await agent.callTool({
    name: "session",
    arguments: { session: name, wait: 30 },
  });

  check(
    "session wait ends Idle with the prompt",
    text(waited).includes("is Idle") && text(waited).includes("Fix the redirect"),
    text(waited)
  );

  const sent = await agent.callTool({
    name: "delegate",
    arguments: { session: name, prompt: "Also add a test" },
  });

  const replied = await agent.callTool({
    name: "session",
    arguments: { session: name, wait: 30 },
  });

  check(
    "delegate with session sends a Turn",
    sent.isError !== true && text(replied).includes("Also add a test"),
    `${text(sent)}\n${text(replied)}`
  );

  const users = (await startUserSession(desktop.client, state.workspaceId)).replace("session_", "");

  await Bun.sleep(1_000);

  const relisted = sessionsOf(await agent.callTool({ name: "hosts", arguments: {} }));
  const theirs = relisted.find((s) => !s.yours && users.startsWith(s.name));

  check(
    "hosts lists the user's session as not yours",
    theirs !== undefined,
    JSON.stringify(relisted)
  );

  const refused = await agent.callTool({
    name: "delegate",
    arguments: { session: theirs?.name ?? users.slice(0, 8), prompt: "Do more" },
  });

  check(
    "more work for the user's session is refused",
    refused.isError === true && text(refused).includes("was not started by you"),
    text(refused)
  );

  return name;
};

const run = async () => {
  const agent = await signIn();
  const desktop = await connectDesktop(state.socketPath);

  try {
    const listed = await agent.callTool({ name: "hosts", arguments: {} });
    const hosts = Schema.decodeUnknownSync(Listed)(listed.structuredContent).hosts;
    check(
      "hosts lists studio online",
      hosts.some((h) => h.name === "studio" && h.online),
      text(listed)
    );

    const name =
      state.harness === "real" ? await realTurn(agent) : await scriptedTurns(agent, desktop);

    await turnOff(desktop.client);

    const cut = await agent.callTool({
      name: "delegate",
      arguments: { session: name, prompt: "One more" },
    });

    check(
      "route off cuts the agent with E-HOST-OFFLINE",
      cut.isError === true && text(cut).includes("E-HOST-OFFLINE"),
      text(cut)
    );
  } finally {
    await agent.close();
    await desktop.close();
  }
};

await run();

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);

process.exit(failures === 0 ? 0 : 1);
