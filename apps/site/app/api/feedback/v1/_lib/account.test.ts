import { PersonId } from "@polaris/protocol";
import { expect, test } from "bun:test";
import { generateKeyPair, SignJWT } from "jose";
import { verifyStatement } from "./account";

test("only a live Account Server statement verifies, and no device key or JWT survives", async () => {
  const issuer = "https://auth.polaris.lux.dev";
  const keys = await generateKeyPair("EdDSA");
  const other = await generateKeyPair("EdDSA");

  const sign = (aud = issuer, exp = "15m") =>
    new SignJWT({
      login: "alex",
      name: "Alex",
      avatarUrl: null,
      commitEmail: null,
      cnf: { noiseKey: "x".repeat(43) },
    })
      .setSubject("person1")
      .setProtectedHeader({ alg: "EdDSA" })
      .setIssuedAt()
      .setExpirationTime(exp)
      .setIssuer(issuer)
      .setAudience(aud)
      .sign(keys.privateKey);

  const statement = await sign();
  const trusted = async () => keys.publicKey;
  expect(await verifyStatement(statement, trusted)).toEqual({
    kind: "account",
    personId: PersonId.make("person1"),
    login: "alex",
    name: "Alex",
    email: null,
  });
  expect(await verifyStatement(statement, async () => other.publicKey)).toBeNull();
  expect(await verifyStatement(await sign("other"), trusted)).toBeNull();
  expect(await verifyStatement(await sign(issuer, "-1s"), trusted)).toBeNull();
});
