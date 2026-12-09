import { AwsV4Signer } from "aws4fetch";
import { PROFILE_CONTENT_TYPE, PROFILE_MAX_TTL_SECONDS } from "@polaris/telemetry";
import type { Presign } from "./profiles";

interface R2Config {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export function r2Presign(config: R2Config, now = Date.now): Presign {
  return async ({ id, installationId, byteLength, sha256Hex, expiresAtUnixSeconds }) => {
    const date = new Date(now());
    const ttl = expiresAtUnixSeconds - Math.floor(date.getTime() / 1_000);

    if (ttl < 1 || ttl > PROFILE_MAX_TTL_SECONDS) throw new Error("Invalid CPU Profile expiry");

    const url = new URL(`https://${config.accountId}.r2.cloudflarestorage.com`);

    url.pathname = `/${config.bucket}/${installationId}/${id}`;
    url.searchParams.set("X-Amz-Expires", String(ttl));

    const headers = {
      "content-length": String(byteLength),
      "content-type": PROFILE_CONTENT_TYPE,
      "if-none-match": "*",
      // R2 does not document full-object SHA-256 checksums for single PUT uploads.
      "x-amz-meta-sha256": sha256Hex,
    };

    const signer = new AwsV4Signer({
      url: url.href,
      method: "PUT",
      headers,
      service: "s3",
      region: "auto",
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      datetime: date.toISOString().replace(/[:-]|\.\d{3}/g, ""),
      signQuery: true,
      allHeaders: true,
    });

    const signed = await signer.sign();

    return { url: signed.url.href, headers };
  };
}
