import { PersonId } from "@polaris/protocol";
import { expect, test } from "bun:test";
import { generateKeyPair, SignJWT } from "jose";
import { diagnosticsStatementBinding, DiagnosticsBundleId } from "@polaris/feedback";
import { verifyStatement } from "./account";

test("V-450: a signed Account assertion authorizes only its request, never a relay statement", async () => {
  const issuer = "https://auth.polaris.lux.dev";
  const keys = await generateKeyPair("EdDSA");
  const other = await generateKeyPair("EdDSA");

  const ref = {
    bundleId: DiagnosticsBundleId.make("a".repeat(32)),
    sha256Hex: "a".repeat(64),
    byteLength: 100,
  };

  const binding = diagnosticsStatementBinding(ref, "challenge");

  const sign = (noiseKey: string, aud = issuer, age = 0, lifetime = 900) => {
    const issued = Math.floor(Date.now() / 1000) - age;

    return new SignJWT({
      login: "alex",
      name: "Alex",
      avatarUrl: null,
      commitEmail: null,
      cnf: { noiseKey },
    })
      .setSubject("person1")
      .setProtectedHeader({ alg: "EdDSA" })
      .setIssuedAt(issued)
      .setExpirationTime(issued + lifetime)
      .setIssuer(issuer)
      .setAudience(aud)
      .sign(keys.privateKey);
  };

  const statement = await sign(binding);
  const trusted = async () => keys.publicKey;
  expect(await verifyStatement(statement, binding, trusted)).toEqual({
    kind: "account",
    personId: PersonId.make("person1"),
    login: "alex",
    name: "Alex",
    email: null,
  });
  expect(
    await verifyStatement(statement, diagnosticsStatementBinding(ref, "other"), trusted)
  ).toBeNull();
  expect(await verifyStatement(statement, binding, async () => other.publicKey)).toBeNull();

  for (const token of [
    await sign("x".repeat(43)),
    await sign(binding, "other"),
    await sign(binding, issuer, 601),
    await sign(binding, issuer, 0, 901),
    await sign(binding, issuer, 10, 5),
  ])
    expect(await verifyStatement(token, binding, trusted)).toBeNull();
});
