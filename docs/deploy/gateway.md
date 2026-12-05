# Deploying the Polaris Gateway on Polaris Cloud

The ordered steps that put the Polaris Gateway ([apps/gateway](../../apps/gateway/README.md),
ADR 0124) live at `https://mcp.polaris.lux.dev`, in the Polaris project on Railway. The owner
runs them; nothing here has been run against Railway, AWS or DNS. Values come from the
gateway, Account Server and relay READMEs and their code at `2b440c01a`; docs facts from
docs.railway.com as of 2026-12-05.

| | Polaris Cloud |
|---|---|
| Gateway origin | `https://mcp.polaris.lux.dev` (resource `https://mcp.polaris.lux.dev/mcp`) |
| Account Server (issuer) | `https://auth.polaris.lux.dev` |
| Relay | `wss://relay.polaris.lux.dev/v1` |
| KMS key | `arn:aws:kms:us-east-1:590183943093:key/d558356d-315d-437c-bfe9-dfba33ff8148` |
| KMS alias | `arn:aws:kms:us-east-1:590183943093:alias/polaris-gateway` |
| IAM user | `polaris-gateway`, inline policy `polaris-gateway-kms` |

## The order, and why

1. Prerequisites (versions, Railway plan).
2. The Railway service, Postgres and static egress IPs, deployed with **no public domain**.
3. The relay lists the gateway's egress IPs.
4. The Account Server names the gateway's resource.
5. DNS and the custom domain: the gateway goes live.
6. Smoke check.

The gateway goes public last. Before step 3 it could hold at most 32 Host links (the relay's
per-address cap), and before step 4 no agent can get a token for it, so the Desktop App's
registration (step 3 of "Turning the route on") fails with 400 from the Account Server.

## 0. Prerequisites

- **The Account Server** in production runs a build with MCP OAuth (ENG-1184, `11397b7ad` or
  later on main): check the deployed commit in Railway's deployment details. Its discovery
  document stays 404 until step 4 sets `MCP_RESOURCES`.
- **The relay** in production runs a build that reads `POLARIS_RELAY_GATEWAY_ADDRESSES`
  (apps/relay README, Limits). An older relay ignores it and the gateway hits the 32-socket cap.
- **The Railway workspace is on the Pro plan.** Static Outbound IPs are Pro only (step 2.4).
- Hosts that will use Remote Agents run a Polaris release with the `remoteAgents.*` RPCs, and
  the Desktop App one with the Remote access card.

## 1. AWS KMS (done 2026-12-05)

Done by the Lead with the owner's AWS CLI: the symmetric key above (`ENCRYPT_DECRYPT`,
automatic rotation on), `alias/polaris-gateway`, and the IAM user `polaris-gateway` whose
inline policy `polaris-gateway-kms` allows `kms:Encrypt`, `kms:Decrypt`,
`kms:GenerateDataKey` and `kms:DescribeKey` on the key ARN only (the gateway README's policy).

**Not done: the access key.** Create it in step 2.5, straight into Railway's variables, and
nowhere else. Railway has no workload identity federation, so the gateway uses this long-lived
key; rotate it every 90 days (below).

Never point `POLARIS_GATEWAY_KMS_KEY` at another key once links exist: link keys sealed under
one key open only under it, and every Host would have to turn its route off and on again.

## 2. Railway: the gateway service

### 2.1 The service

In the Polaris project, production environment:

1. **New → Empty service**, named `gateway` (start empty so nothing deploys before the
   settings and variables are in).
2. **Settings → Source**: connect the Polaris GitHub repository, branch `main`. Leave
   **Root Directory** empty: the Dockerfile builds from the repository root.
3. **Settings → Build**: builder **Dockerfile**. Set the service variable
   `RAILWAY_DOCKERFILE_PATH=apps/gateway/Dockerfile` (Railway's documented way to name a
   Dockerfile that isn't at the root).
4. **Settings → Build → Watch Paths**:
   `apps/gateway/**`, `packages/protocol/**`, `packages/client/**`, `bun.lock`,
   `package.json`, `patches/**`.
5. **Settings → Deploy**:
   - Healthcheck path `/healthz`, timeout `60` s. Startup migrates the database and checks
     the KMS key before it serves; a KMS that hangs fails within about 15 s.
   - Replicas `1`, as the gateway README specifies: each Host link's relay socket and Noise
     session live in that process's memory.
   - Restart policy **On failure**, max retries `10`.
   - Serverless (App Sleep) **off**.
   - Region: any; the static IPs (2.4) belong to the region, so pick it before 2.4 and don't
     move it afterwards.

These settings live on the service. Railway has deprecated Config as Code: new services can't
opt into `railway.json`, and existing files stop being read on 2027-01-01, so the repository
keeps no `railway.json` for the gateway (as for the relay).

### 2.2 Postgres

**New → Database → PostgreSQL** in the same project, named `gateway-db`. It holds only the
Host registry and sealed link keys (gateway README, "What it stores and logs"). Turn on its
backups (**Backups** tab) if the plan offers them: losing the registry means every Host turns
its route off and on again.

### 2.3 Variables

On `gateway`, **Variables → Raw editor**:

```sh
POLARIS_GATEWAY_URL=https://mcp.polaris.lux.dev
POLARIS_GATEWAY_ISSUER=https://auth.polaris.lux.dev
POLARIS_GATEWAY_RELAY_URLS=wss://relay.polaris.lux.dev/v1
DATABASE_URL=${{gateway-db.DATABASE_URL}}
POLARIS_GATEWAY_KMS_KEY=arn:aws:kms:us-east-1:590183943093:alias/polaris-gateway
PORT=8080
RAILWAY_DOCKERFILE_PATH=apps/gateway/Dockerfile
```

- `DATABASE_URL` is a reference to the Postgres service's private URL; use the database
  service's actual name if it differs.
- `PORT=8080` matches the image's default and pins the port Railway's health check and domain
  target use.
- Don't set `AWS_REGION` (the ARN's region is used) or `AWS_ENDPOINT_URL_KMS` (tests only).
- `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` come in 2.5.

### 2.4 Static egress IPs

**Settings → Networking → Enable Static IPs**. Railway shows the service's IPv4 addresses for
its region: three, with outbound traffic balanced over them ("HA Static Outbound IPs"). Write
all three down for step 3 and the optional IAM condition. Leave **Outbound IPv6** off on this
service, so the relay sees these IPv4 addresses. See "The relay's egress question" below.

### 2.5 The access key, then the first deploy

1. `aws iam create-access-key --user-name polaris-gateway`. Paste `AccessKeyId` and
   `SecretAccessKey` into the service's variables as `AWS_ACCESS_KEY_ID` and
   `AWS_SECRET_ACCESS_KEY`; don't save the output anywhere else.
2. Deploy. The service has no public domain yet, so only the health check reaches it.
3. In the deployment's logs, expect the migrations, then `{"event":"gateway.start","port":8080}`.
   A `KeyVaultError` names the key and the action AWS refused; a refusal of
   `kms:GenerateDataKey` or `kms:Decrypt` means the policy or the key's key policy is off. This
   is also the first run of the four-action policy with `polaris-gateway`'s own credentials.

## 3. The relay

On the relay's Railway service, set:

```sh
POLARIS_RELAY_GATEWAY_ADDRESSES=<ip1>,<ip2>,<ip3>
POLARIS_RELAY_TRUST_PROXY=true
```

with the three IPs from 2.4, then redeploy the relay. `POLARIS_RELAY_TRUST_PROXY` should already
be `true` behind Railway's edge (relay README, Running); check it. A redeploy drops every relay
socket, and Hosts and devices reconnect by themselves; do it at a quiet time.

`POLARIS_RELAY_MAX_CONNECTIONS_PER_GATEWAY` stays at its default, 1,024: the gateway's sockets
are Host links with a call in the last 5 minutes.

**The address the relay sees.** With `POLARIS_RELAY_TRUST_PROXY` on, the relay reads the
client's address from `POLARIS_RELAY_CLIENT_IP_HEADER`, default `x-real-ip`: the header
Railway's docs list as the client's IP, set by its edge. Leave the variable unset on Railway.
It never reads `X-Forwarded-For` unless that variable names it, so a hop a client sends can't
claim a gateway address. A missing or malformed header counts the proxy's own address, so if
Railway ever stops sending `X-Real-IP`, every client shares one address's limits: the gateway
would be capped at 32 sockets, not given 1,024.

### The relay's egress question

**Railway does give a service static egress IPs, on the Pro plan.** From
docs.railway.com/networking/static-outbound-ips: *"Static Outbound IPs let customers on the Pro
plan assign permanent outbound IPv4 addresses to a service. These IP addresses are used for
outbound traffic from any replicas running within the service. Traffic will be balanced over
multiple IPs."* Enable it in the service's Networking settings (or `railway outbound-network
static-ip enable --service gateway`), then redeploy. The caveats that matter here:

- The addresses **may be shared with other Railway customers**. Listing them in
  `POLARIS_RELAY_GATEWAY_ADDRESSES` also lifts the per-address socket cap to 1,024 for any of
  those tenants. The other limits (new sockets per address 1/s burst 20, per-socket rates,
  sockets in all) still hold for them. Accept that, or don't use the exemption.
- **Moving the service to another region changes the IPs**: update the relay first, then move.
- Without Pro, or before the IPs are in: Railway's default egress is a shared, changing pool,
  so there is no address to list.

Without a static IP, the options are:

1. **Run without the exemption (launch-size only).** The gateway's sockets count against the
   default 32 per address, so at most 32 Host links with a call in the last 5 minutes; the
   33rd Host's call fails until one idles out. And since the pool is shared, other Railway
   tenants' relay sockets count against the same 32. Fine for the first handful of users,
   not beyond.
2. **Raise `POLARIS_RELAY_MAX_CONNECTIONS_PER_IP` for everyone.** Lifts the cap for the
   gateway and for every client equally; weakens the relay's main abuse limit. Not
   recommended.
3. **Authenticate the gateway instead of its address** (a relay change): the gateway proves a
   gateway identity in the handshake and the relay lifts the cap for that key. Removes the IP
   dependency entirely, and the shared-IP caveat above with it. A follow-up, not a launch
   step.
4. **Dial the relay over Railway's private network.** Not available today: the gateway accepts
   only `wss://` relay URLs, and private networking is plain `ws://` to
   `relay.railway.internal`; it would need a gateway change and the relay to trust the private
   range.

Recommendation: Pro plan static IPs now (option 1 only if the workspace isn't on Pro yet),
and option 3 as the lasting fix.

## 4. The Account Server

On the Account Server's Railway service, set:

```sh
MCP_RESOURCES=https://mcp.polaris.lux.dev/mcp
```

and redeploy. Nothing else is needed for Remote Agents: `BETTER_AUTH_URL`
(`https://auth.polaris.lux.dev`), `BETTER_AUTH_SECRET`, `DATABASE_URL` and the GitHub OAuth app
are already set, and Remote Agent clients use Client ID Metadata Documents, so there is no
client to register. `TRUSTED_ORIGINS` is unchanged: the consent pages are the Account Server's
own.

Check:

```sh
curl -s https://auth.polaris.lux.dev/.well-known/oauth-authorization-server | jq '{issuer, client_id_metadata_document_supported, scopes_supported}'
# {"issuer":"https://auth.polaris.lux.dev","client_id_metadata_document_supported":true,"scopes_supported":["agent","offline_access"]}
```

Unset `MCP_RESOURCES` turns MCP OAuth, its pages and the Remote Agents API off (404).

## 5. DNS: going live

1. On `gateway`, **Settings → Networking → Custom Domain**: `mcp.polaris.lux.dev`, target port
   `8080`. Railway shows a `CNAME` record (e.g. `xxxxxx.up.railway.app`) and a `TXT` record for
   ownership.
2. At the DNS host for `lux.dev`, add both records exactly as shown. If the zone is on
   Cloudflare, the `CNAME` must be **DNS only** (grey cloud): `mcp.polaris.lux.dev` is a
   second-level subdomain, which Cloudflare's proxy can't cover without Advanced Certificate
   Manager, and the gateway must see Railway's edge directly.
3. Wait until Railway shows the domain verified with a certificate.

Railway's edge suits the gateway as it is: HTTP requests may run up to 15 minutes while data
flows and 5 minutes idle, over `session`'s 60 s `wait`; idle HTTP/1.1 keep-alive connections
close after 60 s between requests, which clients handle by reconnecting.

## 6. Smoke check

From any machine:

```sh
curl -s https://mcp.polaris.lux.dev/healthz
# ok
curl -s https://mcp.polaris.lux.dev/.well-known/oauth-protected-resource/mcp
# {"resource":"https://mcp.polaris.lux.dev/mcp","authorization_servers":["https://auth.polaris.lux.dev"],"scopes_supported":["agent"],"bearer_methods_supported":["header"],"resource_name":"Polaris"}
curl -s -o /dev/null -D - -X POST https://mcp.polaris.lux.dev/mcp | grep -i www-authenticate
# www-authenticate: Bearer scope="agent offline_access", resource_metadata="https://mcp.polaris.lux.dev/.well-known/oauth-protected-resource/mcp"
```

(These three answered exactly so from the image built at `2b440c01a`, run locally with these
variables.)

Then end to end, by hand. The live rig in `apps/gateway/src/live` can't do this part: it starts
its own Account Server, gateway and relay on the Mac behind tunnels and never targets Polaris
Cloud.

1. Desktop App, signed in to the Polaris Account: Settings → Hosts → a host → Remote access →
   turn Remote agents on (it uses `https://mcp.polaris.lux.dev`, `POLARIS_CLOUD_GATEWAY_URL`).
   It must reach "on"; a failure at registration points to step 4, at enable to the relay.
2. In claude.ai: add a custom connector at `https://mcp.polaris.lux.dev/mcp`, sign in, consent.
3. Ask it to list hosts (`hosts`: the Host is Online), delegate a short read-only prompt
   (`delegate`), and follow it (`session` with `wait`).
4. Desktop App: the Remote agents list shows Claude; turn the route off and check the next
   call fails with `E-HOST-OFFLINE`.
5. Gateway logs: `gateway.*` lines with no errors; relay logs: no `relay.refused` for the
   gateway.

## Rollback

- **A bad gateway deploy**: in Railway, **Deployments → a previous deployment → Rollback**.
  Migrations run forward on every start and the old image doesn't undo them, so roll back only
  to a build whose migrations are a prefix of the current ones (`apps/gateway/drizzle`); after
  a migration change, fix forward instead.
- **Take the gateway offline**: remove the custom domain `mcp.polaris.lux.dev` from the
  service. Hosts with the route on see it as down; no Host data is at risk.
- **Turn Remote Agents off for everyone at once**: unset `MCP_RESOURCES` on the Account Server
  and redeploy it. No new tokens are issued; tokens already issued live up to 15 minutes.
- **The relay**: unset `POLARIS_RELAY_GATEWAY_ADDRESSES` and redeploy; the gateway falls back to
  the 32-socket cap.
- **Never**: change `POLARIS_GATEWAY_KMS_KEY`, or schedule the KMS key for deletion, while the
  registry holds links. Disabling the key stops every link from opening until it is enabled again.

## Rotating the access key (every 90 days)

An IAM user holds at most two access keys, so rotation fits in that slot:

1. `aws iam create-access-key --user-name polaris-gateway`: the second key.
2. Set `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` on `gateway` to it and deploy.
3. Check: the deployment passes its health check (startup ran `DescribeKey`,
   `GenerateDataKey` and `Decrypt` with the new key), then the smoke's `curl`s and one
   `hosts` call from a connected agent.
4. `aws iam update-access-key --user-name polaris-gateway --access-key-id <old> --status Inactive`.
5. Wait a day; check `aws iam get-access-key-last-used --access-key-id <old>` shows no use since
   step 2 (and `<new>` does).
6. `aws iam delete-access-key --user-name polaris-gateway --access-key-id <old>`.

If step 3 fails, set the old key back (it is still active) and redeploy. A reminder for the
next rotation: a calendar entry, or an AWS Config rule `access-keys-rotated`
(`maxAccessKeyAge: 90`).

## Optional hardening

**Pin the key to the gateway's IPs.** With static IPs, add to `polaris-gateway-kms`'s
statement:

```json
"Condition": { "IpAddress": { "aws:SourceIp": ["<ip1>/32", "<ip2>/32", "<ip3>/32"] } }
```

A leaked key then works only from those addresses (which may be shared with other Railway
tenants, so it narrows rather than closes the door). A region move or a change of IPs makes
the gateway fail startup with a `KeyVaultError` on `kms:DescribeKey`: update the condition
first.

**CloudTrail alerting.** KMS calls are management events, so a CloudTrail trail logging
management events (the first copy is free) records every `polaris-gateway` call. Then an
EventBridge rule on `"detail-type": "AWS API Call via CloudTrail"` that sends to an SNS topic
mailed to the owner, matching any of:

- `detail.userIdentity.userName = "polaris-gateway"` with `detail.errorCode` present (refused
  calls: a wrong key, a revoked policy, or someone probing with a leaked key);
- `detail.userIdentity.userName = "polaris-gateway"` with `detail.sourceIPAddress` not one of the
  static IPs (the key used from elsewhere);
- `detail.eventSource = "iam.amazonaws.com"`, `detail.eventName` one of `CreateAccessKey`,
  `PutUserPolicy`, `AttachUserPolicy`, with `detail.requestParameters.userName =
  "polaris-gateway"`.
