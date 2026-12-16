import { WebAppPasskey } from "@polaris/protocol";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { and, eq, gt, inArray, isNull, lte } from "drizzle-orm";
import { Option, Schema } from "effect";
import type { Database } from "../db/index.ts";
import { session, user, webBrowser, webChallenge, webPasskey } from "../db/schema.ts";
import { finishStepUp } from "./authorize.ts";
import { error, lockPerson, sessionOf, type WebContext } from "./context.ts";

const noStore = { headers: { "cache-control": "no-store" } };

const invalid = () => error("InvalidRegistration", 400);

const required = () => error("PasskeyRequired", 403);

const unauthorized = () => error("Unauthorized", 401);

const expiresAt = () => new Date(Date.now() + 5 * 60_000);

const approvalId = (sessionId: string) => `add:${sessionId}`;

type Person = NonNullable<Awaited<ReturnType<typeof sessionOf>>>;

type Transaction = Parameters<typeof lockPerson>[0];

const encoded = Schema.String.check(Schema.isPattern(/^[\w-]+$/));

const credential = {
  id: encoded.check(Schema.isMaxLength(1364)),
  rawId: encoded.check(Schema.isMaxLength(1364)),
  type: Schema.Literal("public-key"),
};

const readRegistration = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      name: WebAppPasskey.fields.name.check(Schema.isTrimmed(), Schema.isPattern(/^\P{Cc}+$/u)),
      response: Schema.Struct({
        ...credential,
        response: Schema.Struct({ clientDataJSON: encoded, attestationObject: encoded }),
      }),
    })
  )
);

const readAssertion = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      response: Schema.Struct({
        ...credential,
        response: Schema.Struct({
          clientDataJSON: encoded,
          authenticatorData: encoded,
          signature: encoded,
          userHandle: Schema.optionalKey(Schema.NullOr(encoded)),
        }),
      }),
    })
  )
);

const Options = Schema.Struct({
  continue: Schema.optionalKey(encoded.check(Schema.isMaxLength(512))),
  removePasskey: Schema.optionalKey(encoded.check(Schema.isMaxLength(128))),
  removeHost: Schema.optionalKey(
    Schema.NonEmptyString.check(Schema.isMaxLength(1024), Schema.isPattern(/^[^\0]+$/))
  ),
});

const readOptions = Schema.decodeUnknownOption(Schema.fromJsonString(Options));

const purposeOf = (input: typeof Options.Type) => {
  if (input.continue) return "step-up";

  if (input.removeHost) return "remove-host";

  if (input.removePasskey) return "remove-passkey";

  return "assert-add";
};

const readClient = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      challenge: encoded.check(Schema.isMaxLength(128)),
      crossOrigin: Schema.optionalKey(Schema.Literal(false)),
    })
  )
);

export async function listPasskeys(db: Database, userId: string): Promise<WebAppPasskey[]>;
export async function listPasskeys(
  db: Database,
  userId: string,
  details: true
): Promise<Array<WebAppPasskey & { lastUsedAt: string | null }>>;
export async function listPasskeys(db: Database, userId: string, details = false) {
  const rows = await db
    .select({
      passkeyId: webPasskey.id,
      name: webPasskey.name,
      createdAt: webPasskey.createdAt,
      lastUsedAt: webPasskey.lastUsedAt,
    })
    .from(webPasskey)
    .where(eq(webPasskey.userId, userId))
    .orderBy(webPasskey.createdAt, webPasskey.id);

  return rows.map(({ passkeyId, name, createdAt, lastUsedAt }) => {
    const key = { passkeyId, name, createdAt: createdAt.toISOString() };

    return details ? { ...key, lastUsedAt: lastUsedAt?.toISOString() ?? null } : key;
  });
}

// Serialize with Host binding and browser registration, and don't let sign-out race the write.
export const withPerson = (
  ctx: WebContext,
  person: Person,
  run: (tx: Transaction) => Promise<Response>
) =>
  ctx.db.transaction(async (tx) => {
    const { userId, sessionId } = person;
    await lockPerson(tx, userId);

    const [active] = await tx
      .select({ id: session.id })
      .from(session)
      .where(
        and(
          eq(session.id, sessionId),
          eq(session.userId, userId),
          gt(session.expiresAt, new Date())
        )
      )
      .for("share");

    return active ? run(tx) : unauthorized();
  });

const credentials = (tx: Transaction, userId: string) =>
  tx
    .select({ passkeyId: webPasskey.id, id: webPasskey.credentialId })
    .from(webPasskey)
    .where(eq(webPasskey.userId, userId));

// Recheck at registration: a parallel ceremony can add the first key, or remove the one used to approve this one.
const canRegister = async (
  tx: Transaction,
  userId: string,
  keys: Awaited<ReturnType<typeof credentials>>,
  approvedBy: string | null
) => {
  if (approvedBy !== null) return keys.some((key) => key.passkeyId === approvedBy);

  if (keys.length > 0) return false;

  return !(await everBound(tx, userId));
};

const everBound = async (tx: Transaction, userId: string) => {
  const [person] = await tx
    .select({ bound: user.hasBoundHost })
    .from(user)
    .where(eq(user.id, userId));

  return person?.bound !== false;
};

const options = (ctx: WebContext, person: Person, register: boolean, input: typeof Options.Type) =>
  withPerson(ctx, person, async (tx) => {
    const { userId, sessionId } = person;
    const rpID = new URL(ctx.config.origin).hostname;
    const keys = await credentials(tx, userId);
    const ids = keys.map(({ id }) => ({ id }));
    await tx.delete(webChallenge).where(lte(webChallenge.expiresAt, new Date()));

    if (!register) {
      if (!keys.length) return required();

      const result = await generateAuthenticationOptions({
        rpID,
        allowCredentials: ids,
        userVerification: "required",
      });

      await tx.insert(webChallenge).values({
        id: result.challenge,
        challenge: result.challenge,
        sessionId,
        purpose: purposeOf(input),
        continuation: input.continue,
        target: input.removeHost ?? input.removePasskey,
        expiresAt: expiresAt(),
      });

      return Response.json(result, noStore);
    }

    const [approval] = await tx
      .delete(webChallenge)
      .where(
        and(
          eq(webChallenge.id, approvalId(sessionId)),
          eq(webChallenge.sessionId, sessionId),
          eq(webChallenge.purpose, "approved"),
          gt(webChallenge.expiresAt, new Date())
        )
      )
      .returning();

    const passkeyId = approval?.passkeyId ?? null;

    if (!(await canRegister(tx, userId, keys, passkeyId))) return required();

    const [account] = await tx
      .select({ login: user.login, name: user.name })
      .from(user)
      .where(eq(user.id, userId));

    if (!account) return unauthorized();

    const result = await generateRegistrationOptions({
      rpName: "Polaris",
      rpID,
      userID: new TextEncoder().encode(userId),
      userName: account.login,
      userDisplayName: account.name,
      excludeCredentials: ids,
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
    });

    await tx.insert(webChallenge).values({
      id: result.challenge,
      challenge: result.challenge,
      sessionId,
      purpose: "register",
      passkeyId,
      expiresAt: approval?.expiresAt ?? expiresAt(),
    });

    return Response.json(result, noStore);
  });

// The client data only selects a one-use row. SimpleWebAuthn checks it against that row below.
const takeChallenge = async (
  ctx: WebContext,
  person: Person,
  clientData: string,
  purposes: string[]
) => {
  const client = Option.getOrUndefined(
    readClient(Buffer.from(clientData, "base64url").toString("utf8"))
  );

  if (!client) return undefined;

  const [row] = await ctx.db
    .delete(webChallenge)
    .where(
      and(
        eq(webChallenge.id, client.challenge),
        eq(webChallenge.sessionId, person.sessionId),
        inArray(webChallenge.purpose, purposes),
        gt(webChallenge.expiresAt, new Date())
      )
    )
    .returning();

  if (!row) return undefined;

  return {
    row,
    expected: {
      expectedChallenge: row.challenge,
      expectedOrigin: ctx.config.origin,
      expectedRPID: new URL(ctx.config.origin).hostname,
      requireUserVerification: true,
    },
  };
};

const register = async (ctx: WebContext, person: Person, body: string) => {
  const input = Option.getOrUndefined(readRegistration(body));

  if (!input) return invalid();
  const { response, name } = input;
  const pending = await takeChallenge(ctx, person, response.response.clientDataJSON, ["register"]);

  if (!pending) return invalid();

  const result = await verifyRegistrationResponse({
    ...pending.expected,
    response: { ...response, clientExtensionResults: {} },
  }).catch(() => undefined);

  if (!result?.verified) return invalid();
  const { id, publicKey, counter } = result.registrationInfo.credential;

  if (id !== response.id) return invalid();
  const { userId } = person;

  const saved = await withPerson(ctx, person, async (tx) => {
    const keys = await credentials(tx, userId);

    if (!(await canRegister(tx, userId, keys, pending.row.passkeyId))) return required();

    if (pending.row.expiresAt <= new Date()) return invalid();

    const [added] = await tx
      .insert(webPasskey)
      .values({
        id: crypto.randomUUID(),
        userId,
        name,
        credentialId: id,
        publicKey: Buffer.from(publicKey).toString("base64url"),
        counter,
      })
      .onConflictDoNothing()
      .returning({ passkeyId: webPasskey.id });

    return added ? Response.json(added, noStore) : invalid();
  });

  if (saved.ok) ctx.changed(userId);

  return saved;
};

const assertPasskey = async (ctx: WebContext, person: Person, body: string) => {
  const input = Option.getOrUndefined(readAssertion(body));

  if (!input) return invalid();
  const { response } = input;

  const pending = await takeChallenge(ctx, person, response.response.clientDataJSON, [
    "step-up",
    "assert-add",
    "remove-passkey",
    "remove-host",
  ]);

  if (!pending) return invalid();
  const { userId, sessionId } = person;
  const { userHandle, ...data } = response.response;

  if (userHandle != null && userHandle !== Buffer.from(userId).toString("base64url"))
    return invalid();

  const [key] = await ctx.db
    .select()
    .from(webPasskey)
    .where(and(eq(webPasskey.userId, userId), eq(webPasskey.credentialId, response.id)));

  if (!key) return invalid();

  const result = await verifyAuthenticationResponse({
    ...pending.expected,
    response: { ...response, response: data, clientExtensionResults: {} },
    credential: {
      id: key.credentialId,
      publicKey: Buffer.from(key.publicKey, "base64url"),
      counter: key.counter,
    },
  }).catch(() => undefined);

  if (!result?.verified) return invalid();

  const { row } = pending;

  return withPerson(ctx, person, async (tx) => {
    if (row.expiresAt <= new Date()) return invalid();

    // A concurrent use must not roll the counter back. Synced credentials can always report zero.
    const [updated] = await tx
      .update(webPasskey)
      .set({ counter: result.authenticationInfo.newCounter, lastUsedAt: new Date() })
      .where(and(eq(webPasskey.id, key.id), eq(webPasskey.counter, key.counter)))
      .returning({ id: webPasskey.id });

    if (!updated) return invalid();

    if (row.purpose === "step-up") {
      if (!row.continuation) return invalid();

      return finishStepUp(tx, sessionId, row.continuation, key.id);
    }

    const adding = row.purpose === "assert-add";

    const approval = {
      purpose: adding ? "approved" : `approved:${row.purpose}`,
      target: row.target,
      challenge: row.challenge,
      passkeyId: key.id,
      expiresAt: expiresAt(),
    };

    await tx
      .insert(webChallenge)
      .values({
        id: adding ? approvalId(sessionId) : `remove:${sessionId}`,
        sessionId,
        ...approval,
      })
      .onConflictDoUpdate({ target: webChallenge.id, set: approval });

    return Response.json({}, noStore);
  });
};

export const takeRemovalApproval = async (
  tx: Transaction,
  person: Person,
  purpose: "remove-host" | "remove-passkey",
  target: string
) => {
  const [approval] = await tx
    .delete(webChallenge)
    .where(
      and(
        eq(webChallenge.id, `remove:${person.sessionId}`),
        eq(webChallenge.sessionId, person.sessionId),
        eq(webChallenge.purpose, `approved:${purpose}`),
        eq(webChallenge.target, target),
        gt(webChallenge.expiresAt, new Date())
      )
    )
    .returning({ passkeyId: webChallenge.passkeyId });

  if (!approval?.passkeyId) return undefined;
  const keys = await credentials(tx, person.userId);

  return keys.some((k) => k.passkeyId === approval.passkeyId) ? keys : undefined;
};

const remove = async (ctx: WebContext, person: Person, id: string) => {
  const { userId } = person;

  const result = await withPerson(ctx, person, async (tx) => {
    const keys = await takeRemovalApproval(tx, person, "remove-passkey", id);

    if (!keys) return required();

    if (keys.length === 1 && keys[0]?.passkeyId === id && (await everBound(tx, userId)))
      return error("LastPasskeyRequired", 403);

    const [removed] = await tx
      .delete(webPasskey)
      .where(and(eq(webPasskey.id, id), eq(webPasskey.userId, userId)))
      .returning({ id: webPasskey.id });

    if (!removed) return error("PasskeyNotFound", 404);

    await tx
      .delete(webChallenge)
      .where(and(eq(webChallenge.passkeyId, id), eq(webChallenge.purpose, "approved")));

    await tx
      .update(webBrowser)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(webBrowser.userId, userId),
          isNull(webBrowser.revokedAt),
          keys.length === 1 ? undefined : eq(webBrowser.passkeyId, id)
        )
      );

    return new Response(null, { status: 204 });
  });

  if (result.ok) ctx.changed(userId);

  return result;
};

export async function passkeys(ctx: WebContext, request: Request): Promise<Response | undefined> {
  const action = /^\/v1\/account\/passkeys\/([\w-]+)$/.exec(new URL(request.url).pathname)?.[1];

  if (!action || !["POST", "DELETE"].includes(request.method)) return undefined;

  if (request.headers.has("authorization") || request.headers.get("origin") !== ctx.config.origin)
    return unauthorized();
  const person = await sessionOf(ctx, request);

  if (!person) return unauthorized();

  if (request.method === "DELETE") return remove(ctx, person, action);
  const body = await request.text();

  if (body.length > 128 * 1024) return invalid();

  switch (action) {
    case "register-options":
    case "assert-options": {
      const input = Option.getOrUndefined(readOptions(body || "{}", { onExcessProperty: "error" }));
      const creating = action === "register-options";

      if (!input || Object.keys(input).length > (creating ? 0 : 1)) return invalid();

      return options(ctx, person, creating, input);
    }

    case "register":
      return register(ctx, person, body);
    case "assert":
      return assertPasskey(ctx, person, body);
    default:
      return undefined;
  }
}
