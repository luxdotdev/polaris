/**
 * A fake AWS KMS at the HTTP boundary, for tests: it checks SigV4 signatures, binds ciphertexts to
 * their key and EncryptionContext as KMS does, and can deny actions, disable its key or hang.
 */
import { AwsV4Signer } from "aws4fetch";
import { Option, Schema } from "effect";
import type { AwsEnv, KmsAction } from "./kmsClient.ts";

const REGION = "us-east-1";

const ACCOUNT = "111122223333";

const KEY_ID = "1234abcd-12ab-34cd-56ef-1234567890ab";

const KEY_ARN = `arn:aws:kms:${REGION}:${ACCOUNT}:key/${KEY_ID}`;

const ALIAS_ARN = `arn:aws:kms:${REGION}:${ACCOUNT}:alias/polaris-gateway`;

const ACCESS_KEY_ID = "AKIAFAKEGATEWAY";

const SECRET = "fake-secret-access-key";

export interface FakeKms {
  readonly keyArn: string;
  readonly aliasArn: string;
  /** Credentials and the endpoint override that point a vault at this fake. */
  readonly env: AwsEnv;
  /** Every action called, in order. */
  readonly calls: Array<KmsAction>;
  readonly deny: Set<KmsAction>;
  keyState: string;
  /** Hold every request open until its client gives up. */
  hang: boolean;
  /** Called when `hang` holds a request. */
  onHeld: () => void;
  readonly close: () => void;
}

type Reply = readonly [status: number, body: object];

const fail = (status: number, type: string, message: string): Reply => [
  status,
  { __type: `com.amazonaws.kms#${type}`, message },
];

const FakeRequest = Schema.Struct({
  KeyId: Schema.optionalKey(Schema.String),
  CiphertextBlob: Schema.optionalKey(Schema.String),
  EncryptionContext: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

type FakeRequest = typeof FakeRequest.Type;

type Context = FakeRequest["EncryptionContext"];

const decodeRequest = Schema.decodeUnknownOption(Schema.fromJsonString(FakeRequest));

const decodeAction = Schema.decodeUnknownOption(
  Schema.Literals(["DescribeKey", "GenerateDataKey", "Decrypt"])
);

const canonical = (context: Context) =>
  JSON.stringify(Object.entries(context ?? {}).sort(([a], [b]) => a.localeCompare(b)));

const signed = async (request: Request, body: string) => {
  const auth = request.headers.get("authorization") ?? "";
  const names = /SignedHeaders=([^,]+)/.exec(auth)?.[1]?.split(";") ?? [];
  const headers = new Headers();

  for (const name of names) if (name !== "host") headers.set(name, request.headers.get(name) ?? "");

  const expected = await new AwsV4Signer({
    method: request.method,
    url: request.url,
    headers,
    body,
    accessKeyId: ACCESS_KEY_ID,
    secretAccessKey: SECRET,
    service: "kms",
    region: REGION,
    datetime: request.headers.get("x-amz-date") ?? "",
  }).authHeader();

  return expected === auth;
};

export const fakeKms = async (): Promise<FakeKms> => {
  const master = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);

  const additional = (context: Context) =>
    new TextEncoder().encode(`${KEY_ID}\0${canonical(context)}`);

  const wrap = async (plain: Uint8Array, context: Context) => {
    const iv = crypto.getRandomValues(new Uint8Array(12));

    const sealed = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: additional(context) },
      master,
      new Uint8Array(plain)
    );

    return Buffer.concat([iv, new Uint8Array(sealed)]).toString("base64");
  };

  const unwrap = async (blob: string, context: Context) => {
    const bytes = Buffer.from(blob, "base64");

    try {
      return new Uint8Array(
        await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: additional(context) },
          master,
          bytes.subarray(12)
        )
      );
    } catch {
      return null;
    }
  };

  const kms: FakeKms = {
    keyArn: KEY_ARN,
    aliasArn: ALIAS_ARN,
    env: {},
    calls: [],
    deny: new Set(),
    keyState: "Enabled",
    hang: false,
    onHeld: () => {},
    close: () => void server.stop(true),
  };

  const handle = async (action: KmsAction, input: FakeRequest): Promise<Reply> => {
    if (input.KeyId !== KEY_ARN && input.KeyId !== ALIAS_ARN && action !== "Decrypt")
      return fail(400, "NotFoundException", `Key '${input.KeyId ?? ""}' does not exist`);

    if (kms.deny.has(action))
      return fail(400, "AccessDeniedException", `User is not authorized to perform: kms:${action}`);

    if (action === "DescribeKey")
      return [
        200,
        {
          KeyMetadata: {
            KeyId: KEY_ID,
            Arn: KEY_ARN,
            KeyState: kms.keyState,
            KeyUsage: "ENCRYPT_DECRYPT",
            KeySpec: "SYMMETRIC_DEFAULT",
          },
        },
      ];

    if (kms.keyState !== "Enabled")
      return fail(400, "DisabledException", `${KEY_ARN} is disabled.`);

    if (action === "GenerateDataKey") {
      const plain = crypto.getRandomValues(new Uint8Array(32));

      return [
        200,
        {
          KeyId: KEY_ARN,
          Plaintext: Buffer.from(plain).toString("base64"),
          CiphertextBlob: await wrap(plain, input.EncryptionContext),
        },
      ];
    }

    const plain = await unwrap(input.CiphertextBlob ?? "", input.EncryptionContext);

    if (plain === null) return fail(400, "InvalidCiphertextException", "");

    return [200, { KeyId: KEY_ARN, Plaintext: Buffer.from(plain).toString("base64") }];
  };

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const body = await request.text();

      if (kms.hang)
        await new Promise((resolve) => {
          request.signal.addEventListener("abort", resolve);
          kms.onHeld();
        });

      const action = Option.getOrNull(
        decodeAction((request.headers.get("x-amz-target") ?? "").replace("TrentService.", ""))
      );

      const input = Option.getOrNull(decodeRequest(body));

      if (action !== null) kms.calls.push(action);

      const [status, reply] = !(await signed(request, body))
        ? fail(
            400,
            "InvalidSignatureException",
            "The request signature we calculated does not match"
          )
        : action === null || input === null
          ? fail(400, "UnknownOperationException", "")
          : await handle(action, input);

      return Response.json(reply, {
        status,
        headers: { "content-type": "application/x-amz-json-1.1" },
      });
    },
  });

  return Object.assign(kms, {
    env: {
      AWS_ACCESS_KEY_ID: ACCESS_KEY_ID,
      AWS_SECRET_ACCESS_KEY: SECRET,
      AWS_ENDPOINT_URL_KMS: `http://127.0.0.1:${server.port}/`,
    },
  });
};
