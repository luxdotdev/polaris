import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import {
  authMessage,
  fromBase64Url,
  relayAddress,
  toBase64Url,
  verifyEd25519,
  verifyPushTicket,
} from "@polaris/protocol/relay";
import { proveRelayKey, relayIdentityFromSeed } from "@polaris/protocol/relay/party";
import { Option, Schema } from "effect";
import { withBuildLock } from "./testing/buildLock.ts";

const workspace = join(import.meta.dir, "..");

const OutputBatch = Schema.Struct({
  base64url: Schema.Array(Schema.NullOr(Schema.String)),
  ed25519: Schema.Array(Schema.Boolean),
});

const CargoArtifact = Schema.Struct({
  reason: Schema.String,
  executable: Schema.optional(Schema.NullOr(Schema.String)),
  target: Schema.optional(Schema.Struct({ name: Schema.String })),
});

const decodeOutput = Schema.decodeUnknownSync(Schema.fromJsonString(OutputBatch));

const decodeArtifact = Schema.decodeUnknownOption(Schema.fromJsonString(CargoArtifact));

const toHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

interface Ed25519Input {
  readonly keyHex: string;
  readonly msgHex: string;
  readonly sigHex: string;
}

interface RustParityRequest {
  readonly base64url?: ReadonlyArray<string>;
  readonly ed25519?: ReadonlyArray<Ed25519Input>;
}

const findExecutable = (stdout: string): string | null => {
  for (const line of stdout.split("\n")) {
    if (line.trim() === "") continue;
    const msg = decodeArtifact(line);

    if (
      Option.isSome(msg) &&
      msg.value.reason === "compiler-artifact" &&
      msg.value.target?.name === "wire_parity" &&
      msg.value.executable !== null &&
      msg.value.executable !== undefined
    ) {
      return msg.value.executable;
    }
  }

  return null;
};

const compileRustHelper = (): string => {
  const cargo = Bun.which("cargo");

  if (cargo === null) throw new Error("cargo is required to run wire parity tests");

  const targetDir = process.env.CARGO_TARGET_DIR ?? join(workspace, "target");

  const built = withBuildLock(join(targetDir, "contract", "build.sqlite"), () =>
    Bun.spawnSync(
      [
        cargo,
        "test",
        "--locked",
        "-p",
        "polaris-relay",
        "--test",
        "wire_parity",
        "--no-run",
        "--message-format=json",
      ],
      { cwd: workspace, stdout: "pipe", stderr: "pipe" }
    )
  );

  if (built.exitCode !== 0) {
    throw new Error(`cargo could not build wire_parity:\n${built.stderr.toString()}`);
  }

  const exe = findExecutable(built.stdout.toString());

  if (exe === null) throw new Error("wire_parity test executable not found in cargo output");

  return exe;
};

// Built as the file loads, so no test or hook timeout pays for a cold build.
const rustBin = compileRustHelper();

let scratchDir = "";

const runRust = (payload: RustParityRequest) => {
  const inPath = join(scratchDir, "in.json");
  const outPath = join(scratchDir, "out.json");
  writeFileSync(inPath, JSON.stringify(payload));

  const res = Bun.spawnSync([rustBin, "--exact", "check_wire_parity_vectors", "--nocapture"], {
    env: {
      ...process.env,
      POLARIS_WIRE_PARITY_VECTORS: inPath,
      POLARIS_WIRE_PARITY_OUT: outPath,
    },
    stdout: "pipe",
    stderr: "pipe",
  });

  if (res.exitCode !== 0) {
    throw new Error(
      `wire_parity helper failed:\n${res.stdout.toString()}\n${res.stderr.toString()}`
    );
  }

  return decodeOutput(readFileSync(outPath, "utf8"));
};

// Known Curve25519 small-order and non-canonical points (32-byte little-endian y encodings).
const SMALL_ORDER_POINTS: ReadonlyArray<Uint8Array> = [
  Uint8Array.from([1, ...Array<number>(31).fill(0)]),
  Uint8Array.from([0xec, ...Array<number>(30).fill(0xff), 0x7f]),
  new Uint8Array(32),
  Uint8Array.from([...Array<number>(31).fill(0), 0x80]),
  Uint8Array.from([
    0xc7, 0x17, 0x6a, 0x70, 0x3d, 0x4d, 0xd8, 0x4f, 0xba, 0x3c, 0x0b, 0x76, 0x0d, 0x10, 0x67, 0x0f,
    0x2a, 0x20, 0x53, 0xfa, 0x2c, 0x39, 0xcc, 0xc6, 0x4e, 0xc7, 0xfd, 0x77, 0x92, 0xac, 0x03, 0x7a,
  ]),
  Uint8Array.from([0xed, ...Array<number>(30).fill(0xff), 0x7f]),
  Uint8Array.from([0xee, ...Array<number>(30).fill(0xff), 0x7f]),
];

// Ed25519 group order L.
const ED25519_L = BigInt("0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3ed");

const addScalarL = (sig: Uint8Array): Uint8Array => {
  const out = sig.slice();
  let s = 0n;

  for (let i = 31; i >= 0; i--) s = (s << 8n) | BigInt(sig[32 + i] ?? 0);
  const shifted = (s + ED25519_L) & ((1n << 256n) - 1n);

  for (let i = 0; i < 32; i++) out[32 + i] = Number((shifted >> BigInt(i * 8)) & 0xffn);

  return out;
};

const B64_EDGE_CASES: ReadonlyArray<string> = [
  "",
  "=",
  "==",
  "===",
  "====",
  "A",
  "A=",
  "A==",
  "AA=",
  "AA==",
  "AA===",
  "AAA=",
  "AAA==",
  "AAAA=",
  "AAAA==",
  "AQ=",
  "AQ\n==",
  "AB",
  "AQI+",
  "AQI/",
  "A\r\nQ==",
  "éé",
];

type StandardEd25519Kind =
  | "valid"
  | "flip-sig"
  | "flip-msg"
  | "flip-key"
  | "non-canonical-s"
  | "bad-len";

interface StandardEd25519Case {
  readonly kind: StandardEd25519Kind;
  readonly seed: number;
  readonly bit: number;
  /** Drawn by the property, so a replay token rebuilds the same key. */
  readonly keySeed: ReadonlyArray<number>;
}

const buildStandardVector = (c: StandardEd25519Case) => {
  const id = relayIdentityFromSeed(Uint8Array.from(c.keySeed));
  const nonce = Uint8Array.from({ length: 32 }, (_, i) => (c.seed + i) & 0xff);
  const role = c.seed % 2 === 0 ? "host" : "device";
  const msg = authMessage(nonce, role);
  const key = id.publicKey.slice();
  const sig = proveRelayKey(id, nonce, role).slice();

  if (c.kind === "flip-sig") sig[c.bit % 64] = (sig[c.bit % 64] ?? 0) ^ 1;
  else if (c.kind === "flip-msg") msg[c.bit % msg.length] = (msg[c.bit % msg.length] ?? 0) ^ 1;
  else if (c.kind === "flip-key") key[c.bit % 32] = (key[c.bit % 32] ?? 0) ^ 1;
  else if (c.kind === "non-canonical-s") return { key, msg, sig: addScalarL(sig) };
  else if (c.kind === "bad-len") return { key: key.slice(0, c.bit % 31), msg, sig };

  return { key, msg, sig };
};

describe("TS↔Rust wire parity", () => {
  beforeAll(() => {
    scratchDir = mkdtempSync(join(tmpdir(), "polaris-wire-parity-"));
  });

  afterAll(() => {
    if (scratchDir !== "") rmSync(scratchDir, { recursive: true, force: true });
  });

  const b64Char = gen.constantFrom(
    "A",
    "B",
    "Q",
    "a",
    "z",
    "0",
    "9",
    "-",
    "_",
    "=",
    "\n",
    "\r",
    "+",
    "/",
    " ",
    "\t",
    "é"
  );

  const rawString = gen
    .array(b64Char, { minLength: 0, maxLength: 10 })
    .map((chars) => chars.join(""));

  const paddedValid = gen
    .tuple(
      gen.array(gen.int({ min: 0, max: 255 }), { minLength: 0, maxLength: 12 }),
      gen.constantFrom("", "=", "==", "===", "\n", "\r\n", "\n=")
    )
    .map(([bytes, suffix]) => `${toBase64Url(Uint8Array.from(bytes))}${suffix}`);

  const b64Input = gen.oneOf(rawString, paddedValid);

  propTest(
    "from_base64url matches fromBase64Url on acceptance and decoded bytes",
    { maxRuns: 10 },
    property(gen.array(b64Input, { minLength: 1, maxLength: 120 }), (inputs, cx) => {
      const rust = runRust({ base64url: inputs }).base64url;

      for (let i = 0; i < inputs.length; i++) {
        const input = inputs[i]!;
        const tsOpt = fromBase64Url(input);
        const tsHex = Option.isSome(tsOpt) ? toHex(tsOpt.value) : null;
        const rustHex = rust[i] ?? null;

        cx.collect(tsHex !== null ? "accepted" : "rejected");
        expect(rustHex, `b64url-parity:${JSON.stringify(input)}`).toBe(tsHex);
      }
    }).example([[...B64_EDGE_CASES]])
  );

  const standardEd25519Case = gen
    .tuple(
      gen.constantFrom<StandardEd25519Kind>(
        "valid",
        "flip-sig",
        "flip-msg",
        "flip-key",
        "non-canonical-s",
        "bad-len"
      ),
      gen.int({ min: 0, max: 255 }),
      gen.int({ min: 0, max: 63 }),
      gen.array(gen.int({ min: 0, max: 255 }), { minLength: 32, maxLength: 32 })
    )
    .map(([kind, seed, bit, keySeed]): StandardEd25519Case => ({ kind, seed, bit, keySeed }));

  propTest(
    "verify_ed25519 matches WebCrypto on valid, mutated, wrong-length, and non-canonical-S vectors",
    { maxRuns: 10 },
    property(gen.array(standardEd25519Case, { minLength: 1, maxLength: 20 }), async (cases, cx) => {
      const vectors = cases.map(buildStandardVector);

      const rust = runRust({
        ed25519: vectors.map(({ key, msg, sig }) => ({
          keyHex: toHex(key),
          msgHex: toHex(msg),
          sigHex: toHex(sig),
        })),
      }).ed25519;

      for (const [i, { key, msg, sig }] of vectors.entries()) {
        const kind = cases[i]!.kind;
        cx.collect(kind);
        expect(rust[i], `ed25519-parity:${kind}`).toBe(await verifyEd25519(key, msg, sig));
      }
    })
  );

  test("verify_ed25519 and the TS verify agree on every small-order key: refused (ENG-1465)", async () => {
    const host = await relayAddress(new Uint8Array(32));
    const token = "a1".repeat(32);

    const forged = SMALL_ORDER_POINTS.map((point) => {
      const sig = new Uint8Array(64);
      sig.set(point, 0);

      return { point, sig };
    });

    const rustOk = runRust({
      ed25519: forged.map(({ point, sig }) => ({
        keyHex: toHex(point),
        msgHex: "",
        sigHex: toHex(sig),
      })),
    }).ed25519;

    for (const [i, { point, sig }] of forged.entries()) {
      const tsTicketOk = await verifyPushTicket(
        { key: toBase64Url(point), sig: toBase64Url(sig) },
        await relayAddress(point),
        host,
        "sandbox",
        token
      );

      const tsVerifyOk = await verifyEd25519(point, new Uint8Array(0), sig);

      expect(tsTicketOk, `ts-ticket:${toHex(point)}`).toBe(false);
      expect(tsVerifyOk, `ts-small-order:${toHex(point)}`).toBe(false);
      expect(rustOk[i], `rust-small-order:${toHex(point)}`).toBe(false);
    }
  });
});
