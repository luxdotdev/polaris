import { expect } from "bun:test";
import { BlockList, isIP } from "node:net";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { isHostAddress } from "@polaris/protocol";
import { proxyBypassRules } from "./bypass.ts";

/**
 * Independent Chromium proxy bypass oracle:
 * - First token must be `<-loopback>` so implicit loopback bypass is off.
 * - CIDR rules match only IP literals; leading `.` acts as `*.`; `*` matches any substring;
 *   other tokens match the canonical URL host exactly.
 */
const chromiumOracle = (rawRules: string) => {
  const parts = rawRules.split(",");
  const cidrs = new BlockList();
  const exact = new Set<string>();
  const globs: Array<RegExp> = [];

  for (const rule of parts.slice(1)) {
    const slash = rule.indexOf("/");

    if (slash !== -1) {
      const addr = rule.slice(0, slash);
      const prefix = Number(rule.slice(slash + 1));

      cidrs.addSubnet(addr, prefix, isIP(addr) === 6 ? "ipv6" : "ipv4");
    } else if (rule.startsWith(".")) {
      const escaped = rule.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");

      globs.push(new RegExp(`^.*${escaped}$`));
    } else if (rule.includes("*")) {
      const escaped = rule.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");

      globs.push(new RegExp(`^${escaped}$`));
    } else {
      exact.add(rule);
    }
  }

  return {
    first: parts[0],
    bypasses: (rawHost: string): boolean => {
      const canonical = new URL(`http://${rawHost}/`).hostname;

      const bare =
        canonical.startsWith("[") && canonical.endsWith("]") ? canonical.slice(1, -1) : canonical;

      const family = isIP(bare);

      if (family !== 0 && cidrs.check(bare, family === 6 ? "ipv6" : "ipv4")) return true;

      return exact.has(canonical) || globs.some((re) => re.test(canonical));
    },
  };
};

const labelPiece = gen.constantFrom(
  "localhost",
  "ocalhost",
  "host",
  "t",
  "st",
  "a",
  "b",
  "app",
  "dev",
  "web2",
  "a-b",
  "x_y"
);

const label = gen
  .array(labelPiece, { minLength: 1, maxLength: 2 })
  .map((parts) => parts.join("").replace(/^-+|-+$/g, "a") || "a");

const hostname = gen
  .tuple(gen.array(label, { minLength: 1, maxLength: 3 }), gen.bool())
  .map(([labels, trailingDot]) => `${labels.join(".")}${trailingDot ? "." : ""}`);

const extraName = gen
  .array(gen.constantFrom("app", "dev", "test", "t", "host", "localhost", "a", "web2", "box"), {
    minLength: 1,
    maxLength: 2,
  })
  .map((labels) => labels.join("."));

const extraNames = gen.array(extraName, { minLength: 0, maxLength: 4 });

const ipv4 = gen
  .tuple(
    gen.oneOf(gen.constantFrom(0, 1, 10, 126, 127, 128, 192, 255), gen.int({ min: 0, max: 255 })),
    gen.int({ min: 0, max: 255 }),
    gen.int({ min: 0, max: 255 }),
    gen.int({ min: 0, max: 255 })
  )
  .map(([a, b, c, d]) => `${a}.${b}.${c}.${d}`);

const ipv6 = gen.oneOf(
  gen.constantFrom(
    "[::1]",
    "[::]",
    "[0:0:0:0:0:0:0:1]",
    "[::ffff:127.0.0.1]",
    "[::ffff:7f00:1]",
    "[::ffff:127.255.0.1]",
    "[fe80::1]",
    "[2001:db8::1]",
    "[100::1]",
    "[ff::1]"
  ),
  gen
    .tuple(
      gen.int({ min: 0, max: 0xffff }),
      gen.int({ min: 0, max: 0xffff }),
      gen.int({ min: 0, max: 0xffff })
    )
    .map(([a, b, c]) => `[${a.toString(16)}:${b.toString(16)}::${c.toString(16)}]`)
);

propTest(
  "a hostname bypasses the proxy iff it is not a Host address (when ending in a non-digit)",
  property(extraNames, hostname, (extras, host) => {
    const oracle = chromiumOracle(proxyBypassRules(extras));

    expect(oracle.first, "disable-implicit-loopback").toBe("<-loopback>");

    const bare = host.replace(/\.$/, "").toLowerCase();
    const isHost = isHostAddress(host) || extras.includes(bare);
    const bypassed = oracle.bypasses(host);

    if (isHost) {
      expect(bypassed, `host-address-must-not-bypass:${host}`).toBe(false);
    } else if (!/\d\.?$/.test(host) && !/(^|\.)localhost\.?$/i.test(host)) {
      expect(bypassed, `non-host-name-must-bypass:${host}`).toBe(true);
    }
  })
);

propTest(
  "IPv4 literals bypass iff outside 0.0.0.0/8 and 127.0.0.0/8",
  property(extraNames, ipv4, (extras, ip) => {
    const oracle = chromiumOracle(proxyBypassRules(extras));
    const firstOctet = Number(ip.split(".")[0]);
    const isReserved = firstOctet === 0 || firstOctet === 127;

    expect(oracle.bypasses(ip), `ipv4-bypass:${ip}`).toBe(!isReserved);
  })
);

propTest(
  "IPv6 literals bypass iff outside ::/8",
  property(extraNames, ipv6, (extras, ip) => {
    const oracle = chromiumOracle(proxyBypassRules(extras));
    const canonical = new URL(`http://${ip}/`).hostname;
    const bare = canonical.slice(1, -1);
    const inZeroSlash8 = bare.startsWith("::") || /^0{1,4}:/.test(bare) || bare === "0";
    // Refine ::/8: first 8 bits are 0 when leading 16-bit group < 0x0100.
    const firstGroup = bare.startsWith("::") ? 0 : Number.parseInt(bare.split(":")[0]!, 16);
    const isInZeroSlash8 = inZeroSlash8 || firstGroup < 0x0100;

    if (isHostAddress(ip) || isInZeroSlash8) {
      expect(oracle.bypasses(ip), `ipv6-reserved-no-bypass:${ip}`).toBe(false);
    } else {
      expect(oracle.bypasses(ip), `ipv6-external-bypass:${ip}`).toBe(true);
    }
  })
);
