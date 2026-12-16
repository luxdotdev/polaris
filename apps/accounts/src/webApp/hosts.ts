import {
  SignedWebAppHostRegistration,
  WEB_APP_HOST_REGISTRATION_LIFETIME_S,
  WEB_APP_MAX_HOSTS,
  WebAppHostListing,
  WebAppHostRegistration,
  webAppHostRegistrationMessage,
} from "@polaris/protocol";
import { relayAddress, verifyEd25519 } from "@polaris/protocol/relay";
import { and, eq } from "drizzle-orm";
import { Option, Schema } from "effect";
import type { Database } from "../db/index.ts";
import { user, webHost, webPasskey } from "../db/schema.ts";
import { checkRelayUrl } from "../invites/relayUrl.ts";
import { digest, error, opaque, sessionOf, type WebContext, webAccess } from "./context.ts";
import { takeBindApproval } from "./bindApproval.ts";
import { hostRecovery } from "./recovery.ts";
import { hostFeed } from "./hostFeed.ts";
import { withPerson, takeRemovalApproval } from "./passkeys.ts";

const readEnvelope = Schema.decodeUnknownOption(
  Schema.fromJsonString(SignedWebAppHostRegistration)
);

const readRegistration = Schema.decodeUnknownOption(Schema.fromJsonString(WebAppHostRegistration));

const listing = Schema.decodeUnknownSync(WebAppHostListing);

const unauthorized = () => error("Unauthorized", 401);

const invalid = () => error("InvalidRegistration", 400);

const empty = () => new Response(null, { status: 204 });

export const listHosts = async (db: Database, userId: string) => {
  const rows = await db
    .select()
    .from(webHost)
    .where(eq(webHost.userId, userId))
    .orderBy(webHost.name, webHost.hostId);

  return rows.map((row) =>
    listing({
      ...row,
      registeredAt: row.registeredAt.toISOString(),
      lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    })
  );
};

const validFields = (data: WebAppHostRegistration) => {
  const age = Date.now() - Date.parse(data.issuedAt);

  return (
    age >= 0 &&
    age <= WEB_APP_HOST_REGISTRATION_LIFETIME_S * 1000 &&
    data.hostId.length > 0 &&
    Buffer.byteLength(data.hostId) <= 1024 &&
    data.hostId !== "." &&
    data.hostId !== ".." &&
    data.protocolVersion >= 0 &&
    data.protocolVersion <= 2_147_483_647 &&
    ![data.name, data.hostId, data.relayUrl, data.daemonVersion].some((s) => s.includes("\0")) &&
    checkRelayUrl(data.relayUrl) === data.relayUrl
  );
};

const registrationOf = async (request: Request, issuer: string, userId: string) => {
  const envelope = Option.getOrUndefined(readEnvelope(await request.text()));

  if (!envelope) return undefined;
  const data = Option.getOrUndefined(readRegistration(envelope.registration));

  if (!data || data.issuer !== issuer || data.personId !== userId || !validFields(data))
    return undefined;

  const key = Buffer.from(envelope.key, "base64url");
  const sig = Buffer.from(envelope.sig, "base64url");

  if (key.toString("base64url") !== envelope.key || sig.toString("base64url") !== envelope.sig)
    return undefined;

  if ((await relayAddress(key)) !== data.relayAddress) return undefined;

  if (!(await verifyEd25519(key, webAppHostRegistrationMessage(envelope.registration), sig)))
    return undefined;

  const { hostId, name, relayUrl, noiseKey, protocolVersion, daemonVersion } = data;

  return {
    registration: envelope.registration,
    hostId,
    name,
    relayUrl,
    relayAddress: data.relayAddress,
    noiseKey,
    protocolVersion,
    daemonVersion,
  };
};

const bind = async (ctx: WebContext, request: Request) => {
  if (!/^Bearer /i.test(request.headers.get("authorization") ?? "")) return unauthorized();
  const person = await sessionOf(ctx, request);

  if (!person) return unauthorized();
  const { userId } = person;
  const registration = await registrationOf(request, ctx.config.origin, userId);

  if (!registration) return invalid();
  const { registration: text, ...fields } = registration;
  const { hostId } = fields;
  const hostCapability = opaque();

  const result = await withPerson(ctx, person, async (tx) => {
    const [passkey] = await tx
      .select({ id: webPasskey.id })
      .from(webPasskey)
      .where(eq(webPasskey.userId, userId))
      .limit(1);

    if (!passkey) return error("PasskeyRequired", 403);

    const rows = await tx
      .select({ hostId: webHost.hostId })
      .from(webHost)
      .where(eq(webHost.userId, userId));

    if (rows.some((row) => row.hostId === hostId)) return invalid();

    if (rows.length >= WEB_APP_MAX_HOSTS) return error("HostLimit", 409);

    if (!(await takeBindApproval(tx, person.sessionId, text)))
      return error("HostApprovalRequired", 403);
    await tx.insert(webHost).values({ ...fields, userId, capabilityHash: digest(hostCapability) });
    await tx.update(user).set({ hasBoundHost: true }).where(eq(user.id, userId));

    return Response.json({ hostId, hostCapability }, { headers: { "cache-control": "no-store" } });
  });

  if (result.ok) ctx.changed(userId);

  return result;
};

const renew = async (ctx: WebContext, request: Request, hostId: string, hash: string) => {
  const matches = and(eq(webHost.hostId, hostId), eq(webHost.capabilityHash, hash));

  const [host] = await ctx.db
    .select({ userId: webHost.userId, address: webHost.relayAddress })
    .from(webHost)
    .where(matches);

  if (!host) return unauthorized();
  const registration = await registrationOf(request, ctx.config.origin, host.userId);

  // Changing the signing identity requires a new binding from the Desktop App.
  if (registration?.hostId !== hostId || registration.relayAddress !== host.address)
    return invalid();

  const { registration: _text, ...fields } = registration;

  const [updated] = await ctx.db
    .update(webHost)
    .set({ ...fields, registeredAt: new Date() })
    .where(matches)
    .returning({ id: webHost.hostId });

  return updated ? empty() : unauthorized();
};

const remove = async (
  ctx: WebContext,
  request: Request,
  hostId: string,
  hash: string | undefined
) => {
  if (hash === undefined) {
    const person = await sessionOf(ctx, request);

    if (!person) return unauthorized();

    const result = await withPerson(ctx, person, async (tx) => {
      if (!(await takeRemovalApproval(tx, person, "remove-host", hostId)))
        return error("PasskeyRequired", 403);

      const [removed] = await tx
        .delete(webHost)
        .where(and(eq(webHost.hostId, hostId), eq(webHost.userId, person.userId)))
        .returning({ id: webHost.hostId });

      return removed ? empty() : error("HostNotFound", 404);
    });

    if (result.ok) ctx.changed(person.userId);

    return result;
  }

  const [removed] = await ctx.db
    .delete(webHost)
    .where(and(eq(webHost.hostId, hostId), eq(webHost.capabilityHash, hash)))
    .returning({ userId: webHost.userId });

  if (!removed) return unauthorized();
  ctx.changed(removed.userId);

  return empty();
};

const collection = async (ctx: WebContext, request: Request) => {
  if (request.method === "POST") return bind(ctx, request);

  if (request.method !== "GET") return undefined;
  const access = await webAccess(ctx, request);

  if (!access) return unauthorized();

  return Response.json(await listHosts(ctx.db, access.userId), {
    headers: { "cache-control": "no-store" },
  });
};

export async function hosts(ctx: WebContext, request: Request): Promise<Response | undefined> {
  const { pathname } = new URL(request.url);

  if (pathname === "/v1/hosts") return collection(ctx, request);
  const match = /^\/v1\/hosts\/([^/]+)(\/browsers|\/recovery(?:\/approve)?)?$/.exec(pathname);

  if (!match?.[1]) return undefined;
  let hostId: string;

  try {
    hostId = decodeURIComponent(match[1]);
  } catch {
    return invalid();
  }

  if (hostId.includes("\0")) return invalid();

  const capability = /^Capability ([\w-]{43})$/i.exec(
    request.headers.get("authorization") ?? ""
  )?.[1];

  const hash = capability && digest(capability);

  if (!match[2] && request.method === "DELETE") return remove(ctx, request, hostId, hash);

  if (!hash) return unauthorized();

  if (match[2]?.startsWith("/recovery") && request.method === "POST")
    return hostRecovery(ctx, request, hostId, hash, match[2] === "/recovery/approve");

  if (match[2] === "/browsers" && request.method === "GET")
    return hostFeed(ctx, request, hostId, hash);

  if (!match[2] && request.method === "PUT") return renew(ctx, request, hostId, hash);

  return undefined;
}
