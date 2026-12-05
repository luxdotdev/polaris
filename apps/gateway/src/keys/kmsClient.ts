/** The three AWS KMS calls the gateway makes, over KMS's JSON API signed with SigV4 (aws4fetch). */
import { AwsClient } from "aws4fetch";
import { Option, Schema } from "effect";
import { didNotOpen, KeyVaultError } from "./keyVault.ts";

/** A key ARN or alias ARN, e.g. `arn:aws:kms:us-east-1:111122223333:alias/polaris-gateway`. */
export interface KmsKeyArn {
  readonly arn: string;
  readonly partition: string;
  readonly region: string;
}

const KEY_ARN = /^arn:(aws[a-z-]*):kms:([a-z0-9-]+):(\d{12}):(key\/[A-Za-z0-9-]+|alias\/[\w/-]+)$/;

/** The ARN's parts, or null when `value` isn't a KMS key or alias ARN. */
export const parseKmsKeyArn = (value: string): KmsKeyArn | null => {
  const match = KEY_ARN.exec(value);

  if (match === null) return null;

  return { arn: value, partition: match[1] ?? "aws", region: match[2] ?? "" };
};

export type KmsAction = "DescribeKey" | "GenerateDataKey" | "Decrypt";

/** The AWS environment the gateway reads (`process.env`); a key's region comes from its ARN. */
export interface AwsEnv {
  readonly [name: string]: string | undefined;
}

/** What the gateway sends KMS; `EncryptionContext` binds a data key to one link. */
export interface KmsRequest {
  readonly KeyId: string;
  readonly KeySpec?: "AES_256";
  readonly CiphertextBlob?: string;
  readonly EncryptionContext?: Readonly<Record<string, string>>;
}

const KmsFailure = Schema.Struct({
  __type: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  Message: Schema.optionalKey(Schema.String),
});

type KmsFailure = typeof KmsFailure.Type;

const decodeFailure = Schema.decodeUnknownOption(KmsFailure);

const CREDENTIAL_ERRORS = new Set([
  "UnrecognizedClientException",
  "InvalidSignatureException",
  "IncompleteSignature",
  "MissingAuthenticationToken",
  "ExpiredTokenException",
]);

const UNOPENED = new Set([
  "InvalidCiphertextException",
  "IncorrectKeyException",
  "InvalidKeyUsageException",
]);

/** KMS's error name (`__type` without its namespace), and how to quote it. */
const describeFailure = (status: number, failure: KmsFailure) => {
  const name = failure.__type?.split("#").pop() ?? `HTTP ${status}`;
  const said = failure.message ?? failure.Message ?? "";

  return { name, aws: said === "" ? name : `${name}: ${said}` };
};

/** A KMS refusal an operator can act on: which key, which permission. */
const kmsError = (action: KmsAction, key: KmsKeyArn, status: number, failure: KmsFailure) => {
  const { name, aws } = describeFailure(status, failure);

  if (name === "AccessDeniedException")
    return `AWS KMS refused kms:${action} on ${key.arn}. Grant the gateway's IAM principal kms:${action} on that key (README: Running it). AWS said ${aws}`;

  if (CREDENTIAL_ERRORS.has(name))
    return `AWS rejected the gateway's credentials for kms:${action}. Check AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_SESSION_TOKEN. AWS said ${aws}`;

  if (name === "NotFoundException")
    return `AWS KMS has no key ${key.arn} in ${key.region}. Check POLARIS_GATEWAY_KMS_KEY. AWS said ${aws}`;

  if (name === "DisabledException" || name === "KMSInvalidStateException")
    return `AWS KMS key ${key.arn} is disabled or pending deletion. Enable it. AWS said ${aws}`;

  return `AWS KMS failed kms:${action} on ${key.arn}. AWS said ${aws}`;
};

export interface KmsClient {
  readonly key: KmsKeyArn;
  /** KMS's reply, decoded with `reply`; rejects with a {@link KeyVaultError}. */
  readonly call: <A>(
    action: KmsAction,
    request: KmsRequest,
    reply: Schema.Decoder<A>
  ) => Promise<A>;
}

const required = (env: AwsEnv, name: "AWS_ACCESS_KEY_ID" | "AWS_SECRET_ACCESS_KEY") => {
  const value = env[name]?.trim() ?? "";

  if (value === "")
    throw new KeyVaultError({
      message: `POLARIS_GATEWAY_KMS_KEY names an AWS KMS key, so the gateway needs ${name}: the access key of an IAM principal allowed kms:DescribeKey, kms:GenerateDataKey and kms:Decrypt on it.`,
    });

  return value;
};

const endpointOf = (key: KmsKeyArn, env: AwsEnv) =>
  env.AWS_ENDPOINT_URL_KMS?.trim() ||
  `https://kms.${key.region}.amazonaws.com${key.partition === "aws-cn" ? ".cn" : ""}/`;

const awsClient = (key: KmsKeyArn, env: AwsEnv) => {
  const client = new AwsClient({
    accessKeyId: required(env, "AWS_ACCESS_KEY_ID"),
    secretAccessKey: required(env, "AWS_SECRET_ACCESS_KEY"),
    service: "kms",
    region: key.region,
    retries: 2,
    initRetryMs: 100,
  });

  const sessionToken = env.AWS_SESSION_TOKEN?.trim() ?? "";

  if (sessionToken !== "") client.sessionToken = sessionToken;

  return client;
};

export const kmsClient = (key: KmsKeyArn, env: AwsEnv): KmsClient => {
  const aws = awsClient(key, env);
  const endpoint = endpointOf(key, env);

  const send = async (action: KmsAction, request: KmsRequest) => {
    try {
      return await aws.fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/x-amz-json-1.1",
          "x-amz-target": `TrentService.${action}`,
        },
        body: JSON.stringify(request),
      });
    } catch (error) {
      throw new KeyVaultError({
        message: `AWS KMS at ${endpoint} could not be reached for kms:${action}: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  };

  const call = async <A>(
    action: KmsAction,
    request: KmsRequest,
    reply: Schema.Decoder<A>
  ): Promise<A> => {
    const response = await send(action, request);
    const json: unknown = await response.json().catch(() => null);

    if (response.ok)
      return Option.getOrThrowWith(
        Schema.decodeUnknownOption(reply)(json),
        () => new KeyVaultError({ message: `AWS KMS sent an unexpected kms:${action} reply` })
      );

    const failure = Option.getOrElse(decodeFailure(json), (): KmsFailure => ({}));

    if (action === "Decrypt" && UNOPENED.has(describeFailure(response.status, failure).name))
      throw didNotOpen();

    throw new KeyVaultError({ message: kmsError(action, key, response.status, failure) });
  };

  return { key, call };
};
