import { expect, test } from "bun:test";
import { redactText } from "./index.ts";

const value = "Zx9Qk7Lm2Vp4Rt8WsY3n";

const named = [
  ["token ", ""],
  ["secret   ", ""],
  ["auth_token ", ""],
  ["passwd\t", ""],
  ["bearer=", ""],
  ["pin: ", ""],
  ["vault login ", ""],
  ["mosquitto_pub -P ", " -t status"],
  ["openssl enc -k ", " -out backup"],
  ["--pat ", ""],
  ["ENV NPM_TOKEN ", ""],
  ["client.authenticate('", "')"],
] as const;

test.each(named)("redacts the credential after %s (V-529)", (prefix, suffix) => {
  const expected = `${prefix}[redacted]${suffix}`;

  expect(redactText(`${prefix}${value}${suffix}`)).toBe(expected);
  expect(redactText(expected)).toBe(expected);
});

test("redacts a numeric PIN under an explicit label (V-529)", () => {
  expect(redactText("pin: 392761")).toBe("pin: [redacted]");
});

const nearbyPairs = [
  ["secret DbPassword2024Prod = ", "hunter2pass"],
  ["const secret dbPassword2Prod = ", '"hunter2pass"'],
  [`pin: ${value}--passwd := `, "$ecr3t!v"],
  ["bearer= DbPassword2024Prod => ", "'hunter2pass'"],
  ['token "DbPassword2024Prod" &#58; ', "hunter2pass"],
  ["auth_token DbPassword2024Prod \\u003d ", "hunter2pass"],
] as const;

test.each(nearbyPairs)("leaves the key for the pair scanner: %s (V-529)", (prefix, secret) => {
  expect(redactText(prefix + secret)).toBe(`${prefix}[redacted]`);
});

test("redacts a vendor token even when it looks like a key (V-529)", () => {
  const token = ["dckr", "_pat_", value.repeat(2)].join("");

  expect(redactText(`secret ${token} = ordinary`)).toBe("secret [redacted] = ordinary");
});

const visible = [
  "token expired",
  "secret santa",
  "the token bucket",
  "auth_token unavailable",
  "passwd\tchanged",
  "token 2f31b89c90b76548fe3dc2f93ace21689f5aac20",
  "secret B4E8AB20-82E0-4B57-AB14-7F872E8574CA",
  `token ./cache/${value}`,
  `secret ${value}.json`,
  `auth_token ${value}/tmp`,
  `token sha512-${value.repeat(4)}==`,
  `token sha384-${value.repeat(3)}S1aB`,
  `secret v2.12.3-RC4-${value}`,
  "pin: 3",
  "bearer=none",
  "--pat **/*.ts",
  `make -k ${value}`,
  `mosquitto_pub -p ${value}`,
  `client.authenticate('bearer')`,
  "vault login -method=oidc",
  `session_id=${value}`,
  "seed=42 salt=literal",
  `email alice:${value}@example.com`,
  "secret_santa.txt ops_config.json r8_model fly_machine.csv",
];

test.each(visible)("keeps ordinary text: %s (V-529)", (text) => {
  expect(redactText(text)).toBe(text);
});
