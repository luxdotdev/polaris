/**
 * A Polaris Gateway's Host registry (apps/gateway/README.md, The Host registry API): register
 * a Host and get its end of the link, or delete it. Each call carries a registration token.
 */
import { RelayParty } from "@polaris/protocol";
import { Effect, Option, Schema } from "effect";
import type { IpcError } from "../../shared/api.ts";
import type { InternetFetch } from "../net.ts";

/** What `PUT /v1/hosts/{hostId}` answers. */
export const Registered = Schema.Struct({
  hostId: Schema.String,
  name: Schema.String,
  link: RelayParty,
  resource: Schema.String,
  issuer: Schema.String,
});

export type Registered = typeof Registered.Type;

export interface Registration {
  readonly name: string;
  readonly relayAddress: string;
  readonly noiseKey: string;
  readonly relayUrl: string;
}

const ErrorBody = Schema.Struct({
  _tag: Schema.String,
  message: Schema.optionalKey(Schema.String),
});

const decodeError = Schema.decodeUnknownOption(Schema.fromJsonString(ErrorBody));

const decodeRegistered = Schema.decodeUnknownOption(Schema.fromJsonString(Registered));

const unreachable = (gatewayUrl: string): IpcError => ({
  code: "GatewayUnreachable",
  message: `Couldn't reach ${new URL(gatewayUrl).host}. Check your connection and try again.`,
});

/** The gateway's own message says what to do; without one, its status. */
const refused = (response: Response, text: string): IpcError => {
  const body = Option.getOrUndefined(decodeError(text));

  return {
    code: body?._tag ?? "GatewayRefused",
    message: body?.message ?? `The gateway answered ${response.status}.`,
  };
};

const send = (fetch: InternetFetch, gatewayUrl: string, path: string, init: RequestInit) =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(new URL(path, gatewayUrl).toString(), init);

      return { response, text: await response.text() };
    },
    catch: () => unreachable(gatewayUrl),
  });

const headers = (jwt: string) => ({
  accept: "application/json",
  authorization: `Bearer ${jwt}`,
  "content-type": "application/json",
});

const hostPath = (hostId: string) => `/v1/hosts/${encodeURIComponent(hostId)}`;

export const registerHost = (
  fetch: InternetFetch,
  gatewayUrl: string,
  jwt: string,
  hostId: string,
  registration: Registration
): Effect.Effect<Registered, IpcError> =>
  send(fetch, gatewayUrl, hostPath(hostId), {
    method: "PUT",
    headers: headers(jwt),
    body: JSON.stringify(registration),
  }).pipe(
    Effect.flatMap(({ response, text }) => {
      if (!response.ok) return Effect.fail(refused(response, text));

      return Option.match(decodeRegistered(text), {
        onNone: () =>
          Effect.fail<IpcError>({
            code: "GatewayRefused",
            message: "The gateway's answer wasn't a registration.",
          }),
        onSome: Effect.succeed,
      });
    })
  );

/** Unknown ids are fine: the gateway answers 204 for them too. */
export const unregisterHost = (
  fetch: InternetFetch,
  gatewayUrl: string,
  jwt: string,
  hostId: string
): Effect.Effect<void, IpcError> =>
  send(fetch, gatewayUrl, hostPath(hostId), { method: "DELETE", headers: headers(jwt) }).pipe(
    Effect.flatMap(({ response, text }) =>
      response.ok ? Effect.void : Effect.fail(refused(response, text))
    )
  );
