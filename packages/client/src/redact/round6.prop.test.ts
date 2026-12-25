import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { redactText } from "./index.ts";

const labels = gen.constantFrom(
  "token ",
  "secret  ",
  "auth_token ",
  "passwd\t",
  "pin: ",
  "bearer= "
);

const keys = gen.constantFrom(
  "DbPassword2024Prod",
  "ciSecret2Value",
  "Zx9Qk7Lm2Vp4Rt8WsY3n--passwd"
);

const separators = gen.constantFrom(" = ", " : ", " := ", " => ", " %3D ", " &#58; ", " \\u003d ");

const quotes = gen.constantFrom("", '"', "'", '\\"', "&quot;");

const values = gen.constantFrom("hunter2pass", "$ecr3t!v", "synthetic9-credential");

propTest(
  "V-529: an ambiguous label never consumes the next credential's key",
  { seed: 0x529_0002n },
  property(labels, keys, separators, quotes, quotes, values, (label, key, sep, kq, vq, value) => {
    const pair = `${kq}${key}${kq}${sep}${vq}${value}${vq}`;
    const redacted = redactText(`${label}${pair}`);

    expect(redacted).not.toContain(value);
    expect(redacted).toContain(key);
  })
);
