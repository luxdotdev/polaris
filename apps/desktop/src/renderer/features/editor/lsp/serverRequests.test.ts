import { expect, test } from "bun:test";
import * as P from "@polaris/protocol";
import { Schema } from "effect";
import type { LanguageApi } from "../../../../shared/api.ts";
import { LanguageRequestInputs, LanguageRequestOutputs } from "../../../../shared/languages.ts";
import { proposal } from "../refactors/testing.ts";
import { answerServerRequest, type ServerRequestHost } from "./serverRequests.ts";

const context = proposal().fence.context;

const event = (payload: typeof P.LanguageServerRequestPayload.Type) =>
  P.LanguageContextEvent.cases.ServerRequest.make({
    request: P.LanguageServerRequest.make({
      context,
      request: P.LanguageJsonRpcRequest.make({ jsonrpc: "2.0", id: 7, method: "server/ask" }),
      deadline: Date.now() + 5000,
    }),
    payload,
  });

const replies = () => {
  const responses: Array<typeof P.LanguageJsonRpcResponse.Type> = [];

  const api: LanguageApi = {
    request: async (method, input) => {
      if (method !== "languages.server.respond") throw new Error("Unexpected request");
      responses.push(
        Schema.decodeUnknownSync(LanguageRequestInputs["languages.server.respond"])(input).response
      );

      return {
        ok: true,
        value: Schema.decodeUnknownSync(LanguageRequestOutputs[method])(undefined),
      };
    },
    subscribe: () => () => {},
  };

  return { api, responses };
};

const NO_EDITORS: ServerRequestHost = {
  entries: () => [],
  identity: () => null,
  capabilities: () => [],
};

// Settings only matter to a Configuration request, which these don't send.
// SAFETY: neither payload below reads the effective settings.
const SETTINGS = {} as typeof P.LanguageEffectiveSettings.Type;

const answer = async (payload: typeof P.LanguageServerRequestPayload.Type) => {
  const { api, responses } = replies();

  await answerServerRequest(NO_EDITORS, api, "host", SETTINGS, event(payload));
  await Promise.resolve();

  return responses;
};

test("workspace folders answer the context's project root, by its last segment", async () => {
  const [response] = await answer(P.LanguageServerRequestPayload.cases.WorkspaceFolders.make({}));
  const root = context.projectRoot;

  expect(response).toMatchObject({
    id: 7,
    result: [{ uri: `file://${encodeURI(root)}`, name: root.split("/").pop() }],
  });
});

test("an unsupported request is answered with method not found, never left waiting", async () => {
  const [response] = await answer(
    P.LanguageServerRequestPayload.cases.Unsupported.make({ method: "server/ask" })
  );

  expect(response).toMatchObject({ id: 7, error: { code: -32601 } });
});
