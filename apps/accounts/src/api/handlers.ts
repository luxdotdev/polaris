import { Effect, Layer, Redacted } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import {
  acceptInvite,
  createInvite,
  declineInvite,
  inviteForCapability,
  pendingInvites,
  revokeShare,
} from "../invites/index.ts";
import { findByLogin, findPerson, me, setCommitEmail, toPerson } from "../people/index.ts";
import { registrationToken, remoteAgents, revokeRemoteAgent } from "../remoteAgents/index.ts";
import { Accounts, store } from "../server/services.ts";
import { exchangeCode } from "../signIn/index.ts";
import { signStatement } from "../statements/index.ts";
import {
  AccountsApi,
  CapabilityAuth,
  CurrentPerson,
  CurrentShare,
  SessionAuth,
  Unauthorized,
} from "./definition.ts";
import { devicesResponse } from "./longPoll.ts";

export const SessionAuthLive = Layer.effect(
  SessionAuth,
  Effect.gen(function* () {
    const { auth } = yield* Accounts;

    return SessionAuth.of({
      bearer: Effect.fn(function* (handler, { credential }) {
        const token = Redacted.value(credential);

        const session =
          token === ""
            ? null
            : yield* store(() =>
                auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${token}` }) })
              ).pipe(Effect.orDie);

        if (session === null)
          return yield* new Unauthorized({ message: "Sign in to this Account Server." });

        return yield* Effect.provideService(handler, CurrentPerson, {
          personId: session.user.id,
          login: session.user.login,
          sessionId: session.session.id,
        });
      }),
    });
  })
);

export const CapabilityAuthLive = Layer.effect(
  CapabilityAuth,
  Effect.gen(function* () {
    const accounts = yield* Accounts;

    return CapabilityAuth.of({
      capability: Effect.fn(function* (handler, { credential }) {
        const capability = Redacted.value(credential);

        const row =
          capability === ""
            ? undefined
            : yield* inviteForCapability(capability).pipe(
                Effect.provideService(Accounts, accounts),
                Effect.orDie
              );

        if (row === undefined)
          return yield* new Unauthorized({ message: "Unknown or revoked capability." });

        return yield* Effect.provideService(handler, CurrentShare, {
          inviteId: row.id,
          inviteeId: row.inviteeId,
        });
      }),
    });
  })
);

/** The capability names one Share; any other `inviteId` in the path is refused like a bad one. */
const sameShare = Effect.fn(function* (inviteId: string) {
  const share = yield* CurrentShare;

  if (share.inviteId !== inviteId)
    return yield* new Unauthorized({ message: "Unknown or revoked capability." });

  return share;
});

const SignInHandlers = HttpApiBuilder.group(AccountsApi, "signIn", (handlers) =>
  handlers.handle("token", ({ payload }) =>
    exchangeCode(payload.code, payload.code_verifier).pipe(
      Effect.catchTag("StoreError", Effect.die)
    )
  )
);

const AccountHandlers = HttpApiBuilder.group(AccountsApi, "account", (handlers) =>
  handlers
    .handle("me", () => Effect.flatMap(CurrentPerson, (p) => me(p.personId)).pipe(Effect.orDie))
    .handle("setMe", ({ payload }) =>
      Effect.flatMap(CurrentPerson, (p) => setCommitEmail(p.personId, payload.commitEmail)).pipe(
        Effect.catchTag("StoreError", Effect.die)
      )
    )
    .handle("statement", ({ payload }) =>
      Effect.gen(function* () {
        const person = yield* findPerson((yield* CurrentPerson).personId);

        return { jwt: yield* signStatement(person, payload.noiseKey) };
      }).pipe(Effect.orDie)
    )
    .handle("person", ({ query }) =>
      Effect.flatMap(CurrentPerson, (p) => findByLogin(p.personId, query.login)).pipe(
        Effect.map(toPerson),
        Effect.catchTag("StoreError", Effect.die)
      )
    )
);

const InvitesHandlers = HttpApiBuilder.group(AccountsApi, "invites", (handlers) =>
  handlers
    .handle("create", ({ payload }) =>
      Effect.flatMap(CurrentPerson, (p) => createInvite(p.personId, payload)).pipe(
        Effect.catchTag("StoreError", Effect.die)
      )
    )
    .handle("pending", () =>
      Effect.flatMap(CurrentPerson, (p) => pendingInvites(p.personId)).pipe(Effect.orDie)
    )
    .handle("accept", ({ params, payload }) =>
      Effect.flatMap(CurrentPerson, (p) => acceptInvite(p, params.inviteId, payload)).pipe(
        Effect.catchTag("StoreError", Effect.die)
      )
    )
    .handle("decline", ({ params }) =>
      Effect.flatMap(CurrentPerson, (p) => declineInvite(p.personId, params.inviteId)).pipe(
        Effect.catchTag("StoreError", Effect.die)
      )
    )
);

const SharesHandlers = HttpApiBuilder.group(AccountsApi, "shares", (handlers) =>
  handlers
    .handleRaw("devices", ({ params }) =>
      sameShare(params.inviteId).pipe(Effect.flatMap(devicesResponse))
    )
    .handle("revoke", ({ params }) =>
      sameShare(params.inviteId).pipe(
        Effect.andThen(revokeShare(params.inviteId)),
        Effect.catchTag("StoreError", Effect.die)
      )
    )
);

const RemoteAgentsHandlers = HttpApiBuilder.group(AccountsApi, "remoteAgents", (handlers) =>
  handlers
    .handle("list", () =>
      Effect.flatMap(CurrentPerson, (p) => remoteAgents(p.personId)).pipe(Effect.orDie)
    )
    .handle("revoke", ({ params }) =>
      Effect.flatMap(CurrentPerson, (p) => revokeRemoteAgent(p.personId, params.agentId)).pipe(
        Effect.catchTag("StoreError", Effect.die)
      )
    )
    .handle("registration", ({ payload }) =>
      Effect.flatMap(CurrentPerson, (p) => registrationToken(p.personId, payload.resource)).pipe(
        Effect.catchTag("StoreError", Effect.die)
      )
    )
);

export const HandlersLive = Layer.mergeAll(
  SignInHandlers,
  AccountHandlers,
  InvitesHandlers,
  SharesHandlers,
  RemoteAgentsHandlers
).pipe(Layer.provide([SessionAuthLive, CapabilityAuthLive]));
