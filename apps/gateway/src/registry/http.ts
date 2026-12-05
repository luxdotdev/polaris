/** `/v1/hosts` (README: The Host registry API), behind a registration token. */
import { GATEWAY_MAX_HOSTS, RelayParty, RemoteHostName } from "@polaris/protocol";
import { Option, Schema } from "effect";
import type { GatewayConfig } from "../config.ts";
import type { HostLinkRow } from "../db/schema.ts";
import type { Log } from "../log.ts";
import { bearerOf, type TokenVerifier } from "../auth/tokens.ts";
import type { HostRegistration, RegistryStore } from "./store.ts";

const HOSTS_PATH = /^\/v1\/hosts(?:\/([^/]+))?$/;

const HostIdPattern = /^[A-Za-z0-9._:-]{1,128}$/;

const MAX_BODY_BYTES = 16 * 1024;

const PutBody = Schema.Struct({
  name: Schema.String,
  relayAddress: Schema.String,
  noiseKey: Schema.String,
  relayUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  rotate: Schema.optionalKey(Schema.Boolean),
});

const decodeBody = Schema.decodeUnknownOption(Schema.fromJsonString(PutBody));

const isName = Schema.is(RemoteHostName);

const isAddress = Schema.is(RelayParty.fields.relayAddress);

const isNoiseKey = Schema.is(RelayParty.fields.noiseKey);

const failure = (status: number, tag: string, message: string) =>
  Response.json({ _tag: tag, message }, { status });

const unauthorized = () =>
  failure(
    401,
    "Unauthorized",
    "Send a registration token from your Account Server (POST /v1/remote-agents/registration) as the bearer token."
  );

const invalid = (message: string) => failure(400, "InvalidHost", message);

export interface RegistryHttpOptions {
  readonly config: GatewayConfig;
  readonly verifier: TokenVerifier;
  readonly store: RegistryStore;
  readonly log: Log;
  /** A Host was unregistered or got new link keys: its open link must close. */
  readonly forget: (personId: string, hostId: string) => void;
}

export const registryHttp = (options: RegistryHttpOptions) => {
  const { config, store, log } = options;

  const relayOf = (row: HostLinkRow) => row.relayUrl ?? config.relayUrls[0] ?? "";

  const view = (row: HostLinkRow) => ({
    hostId: row.hostId,
    name: row.name,
    relayAddress: row.hostRelayAddress,
    relayUrl: relayOf(row),
    registeredAt: row.registeredAt.toISOString(),
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
  });

  /** The body's fields, checked one by one so the message names the field. */
  const registration = (text: string): HostRegistration | Response => {
    const body = Option.getOrNull(decodeBody(text));

    if (body === null)
      return invalid("The body must be JSON {name, relayAddress, noiseKey, relayUrl?, rotate?}.");

    if (!isName(body.name))
      return invalid(
        "name: 1–40 letters, digits, spaces, '.', '_' or '-', starting with a letter or digit."
      );

    if (!isAddress(body.relayAddress)) return invalid("relayAddress: not a relay address.");

    if (!isNoiseKey(body.noiseKey)) return invalid("noiseKey: not a 32-byte key in base64url.");
    const relayUrl = body.relayUrl ?? null;

    if (relayUrl !== null && !config.relayUrls.includes(relayUrl))
      return failure(
        400,
        "RelayNotAllowed",
        `relayUrl: this gateway dials only ${config.relayUrls.join(", ")}. Point the Host at one of them.`
      );

    return { ...body, relayUrl, rotate: body.rotate ?? false };
  };

  const put = async (personId: string, hostId: string, request: Request) => {
    const text = await request.text();

    if (text.length > MAX_BODY_BYTES) return invalid("The body is too large.");
    const input = registration(text);

    if (input instanceof Response) return input;
    const outcome = await store.put(personId, hostId, input);

    if (!outcome.ok)
      return outcome.reason === "limit"
        ? failure(
            409,
            "HostLimit",
            `You already have ${GATEWAY_MAX_HOSTS} hosts here. Remove one first.`
          )
        : failure(409, "HostNameTaken", "Another of your hosts has that name. Pick another name.");

    log("gateway.registry", { person: personId, host: hostId, change: outcome.change });

    // An update may name a new Host key or relay: a link opened to the old one must not carry on.
    if (outcome.change !== "registered") options.forget(personId, hostId);
    const row = outcome.row;

    return Response.json({
      hostId: row.hostId,
      name: row.name,
      link: { relayAddress: row.linkRelayAddress, noiseKey: row.linkNoiseKey },
      relayUrl: relayOf(row),
      resource: config.resource,
      issuer: config.issuer,
      registeredAt: row.registeredAt.toISOString(),
    });
  };

  const remove = async (personId: string, hostId: string) => {
    if (await store.remove(personId, hostId)) {
      options.forget(personId, hostId);
      log("gateway.registry", { person: personId, host: hostId, change: "deleted" });
    }

    return new Response(null, { status: 204 });
  };

  const route = (personId: string, hostId: string | undefined, request: Request) => {
    if (hostId === undefined)
      return request.method === "GET"
        ? store.list(personId).then((rows) => Response.json(rows.map(view)))
        : Promise.resolve(failure(405, "MethodNotAllowed", "Use GET on /v1/hosts."));

    if (!HostIdPattern.test(hostId)) return Promise.resolve(invalid("hostId: not a Host ID."));

    if (request.method === "PUT") return put(personId, hostId, request);

    if (request.method === "DELETE") return remove(personId, hostId);

    return Promise.resolve(
      failure(405, "MethodNotAllowed", "Use PUT or DELETE on /v1/hosts/{hostId}.")
    );
  };

  /** Answers `/v1/hosts…`, or null for any other path. */
  return async (request: Request): Promise<Response | null> => {
    const match = HOSTS_PATH.exec(new URL(request.url).pathname);

    if (match === null) return null;
    const check = await options.verifier.registration(bearerOf(request));

    if (!check.ok) {
      log("gateway.refused", { reason: `registry-${check.reason}` });

      return check.reason === "unavailable"
        ? failure(
            503,
            "Unavailable",
            "The Account Server's keys could not be fetched. Try again in a minute."
          )
        : unauthorized();
    }

    return route(
      check.value,
      match[1] === undefined ? undefined : decodeURIComponent(match[1]),
      request
    );
  };
};
