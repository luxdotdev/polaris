import { expect } from "bun:test";
import { isAbsolute, relative, resolve } from "node:path";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Schema } from "effect";
import { pathOf } from "./files.ts";
import { SecretKey } from "./model.ts";

const isSecretKey = Schema.is(SecretKey);

const namespaceChars = gen.constantFrom(..."ab01-".split(""));

const headChars = gen.constantFrom(..."ab01-_".split(""));

const tailChars = gen.constantFrom(..."ab01-_.".split(""));

const namespace = gen
  .array(namespaceChars, { minLength: 1, maxLength: 4 })
  .map((cs) => cs.join(""));

const segment = gen
  .tuple(headChars, gen.array(tailChars, { minLength: 0, maxLength: 5 }))
  .map(([head, tail]) => `${head}${tail.join("")}`);

const secretKey = gen
  .tuple(namespace, gen.array(segment, { minLength: 1, maxLength: 3 }))
  .map(([ns, segs]) => [ns, ...segs].join("/"));

const dirGen = gen.constantFrom(
  "/var/polaris/secure",
  "/tmp/app-data/secure",
  "/Users/demo/Library/Application Support/Polaris/secure"
);

propTest(
  "pathOf stays inside dir for every valid SecretKey",
  property(dirGen, secretKey, (dir, key) => {
    expect(isSecretKey(key), "valid-secret-key").toBe(true);

    const base = resolve(dir);
    const target = resolve(pathOf(dir, key));
    const rel = relative(base, target);

    expect(rel.length > 0, "not-dir-itself").toBe(true);
    expect(isAbsolute(rel), "relative-to-dir").toBe(false);
    expect(rel === ".." || rel.startsWith("../") || rel.startsWith("..\\"), "inside-dir").toBe(
      false
    );
    expect(target.endsWith(".bin"), "bin-extension").toBe(true);
  })
);

const relatedPair = gen
  .tuple(namespace, namespace, segment)
  .map(([ns, s1, s2]): readonly [string, string] => [`${ns}/${s1}-${s2}`, `${ns}-${s1}/${s2}`]);

const keyPair = gen.oneOf(gen.tuple(secretKey, secretKey), relatedPair);

propTest(
  "distinct valid SecretKeys map to distinct resolved paths",
  property(dirGen, keyPair, (dir, [a, b]) => {
    if (a === b) return;
    expect(isSecretKey(a), "valid-key-a").toBe(true);
    expect(isSecretKey(b), "valid-key-b").toBe(true);
    expect(resolve(pathOf(dir, a)), "distinct-paths").not.toBe(resolve(pathOf(dir, b)));
  })
);
