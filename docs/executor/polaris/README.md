# Polaris for Executor

The Executor app that imports the Polaris Gateway's MCP endpoint (ENG-1188). Executor runs the
OAuth sign-in; there is no Pairing and no SDK route. The user's guide is
[`apps/site/content/docs/remote-agents.mdx`](../../../apps/site/content/docs/remote-agents.mdx);
the endpoint's contract is [`apps/gateway/README.md`](../../../apps/gateway/README.md).

This folder is not a workspace: it is Executor app source, built by Executor against its own
`apps` framework, never by Bun or Turborepo here.

| File | What |
|---|---|
| `package.json` | Pins `apps@0.0.1-beta.148` (Executor's `framework.release` on 2026-12-05) and `@modelcontextprotocol/sdk@1.32.1`. |
| `provider.ts` | The `Polaris` provider: OAuth discovered from `https://mcp.polaris.lux.dev/mcp`, scopes `agent offline_access`, credentials only to `mcp.polaris.lux.dev`, `mcpHealth` as its check. |
| `index.ts` | One router per linked account (`provider.many()`, each member signs in as themselves) over the gateway's `hosts`, `delegate` and `session`. `kinds` marks `hosts` a query and `delegate` and `session` mutations; the app adds no approvals of its own, since the Host's Grant and Permission Mode decide. |
| `icons.ts` | The Polaris mark (`design/assets/brand/polaris-logo-{ink,white}.svg`) for light and dark, as data URIs. |

## How sign-in works

1. Discovery: the gateway's `401` names its protected-resource metadata, which names the
   resource `https://mcp.polaris.lux.dev/mcp` and the Account Server
   `https://auth.polaris.lux.dev`. Executor sends that resource (RFC 8707) on every request.
2. The Account Server accepts only Client ID Metadata Documents (no dynamic registration, no
   pre-registered clients). Executor Cloud publishes one, so `accounts.oauthSetup` reports
   `mode: "automatic"` there. A local or self-hosted Executor without a published document
   cannot sign in.
3. The consent page names Executor by its document's `client_name`; Hosts record sessions as
   `Started by <client_name>`.
4. `offline_access` is requested so Executor gets a refresh token; access tokens last 15 min.

## Provider identity

`name`, `scopes` and the `oauth2` options form the provider ID. Changing any of them after users
connect forces every account to reconnect; `hosts` and the `health` check do not.

## Checking a change

```sh
cp docs/executor/polaris/{index,provider,icons}.ts docs/executor/polaris/package.json /tmp/exe-polaris/
cd /tmp/exe-polaris && npm install --no-package-lock --ignore-scripts
npx -y -p typescript@7 tsc --ignoreConfig --noEmit --strict --skipLibCheck \
  --module nodenext --moduleResolution nodenext --target es2022 index.ts
bun -e 'const m = await import("./index.ts"); console.log(Object.keys(m.default.accounts.user))'
```

The last line loads the app, which checks the icons and the provider declaration.
