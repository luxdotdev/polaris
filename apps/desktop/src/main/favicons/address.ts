/**
 * Which sites a favicon may be asked of (ADR 0169). The names come from agents' output, so they
 * are hostile: only public names, https on its own port, and only addresses on the internet.
 */
import { BlockList, isIP } from "node:net";

const PRIVATE_V4 = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const;

/** Inside 2000::/3 but not plain internet: protocol use, Teredo, documentation and 6to4. */
const SPECIAL_V6 = [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const;

const notPublic = new BlockList();

for (const [net, prefix] of PRIVATE_V4) notPublic.addSubnet(net, prefix, "ipv4");

for (const [net, prefix] of SPECIAL_V6) notPublic.addSubnet(net, prefix, "ipv6");

const globalV6 = new BlockList();

globalV6.addSubnet("2000::", 3, "ipv6");

/**
 * An address on the public internet. IPv6 must be global unicast, which leaves out loopback,
 * unique-local, link-local, multicast, and every form that carries an IPv4 address inside.
 */
export const isPublicAddress = (address: string): boolean => {
  const family = isIP(address);

  if (family === 4) return !notPublic.check(address, "ipv4");

  return (
    family === 6 &&
    !address.includes("%") &&
    globalV6.check(address, "ipv6") &&
    !notPublic.check(address, "ipv6")
  );
};

/** Suffixes that name machines on a local network, or nothing at all. */
const LOCAL_SUFFIX =
  /\.(?:local|localhost|internal|intranet|lan|home|corp|private|test|invalid|onion|arpa)$/;

/** A name that could be a public site: dotted, not an IP address, not a local network's. */
export const isPublicName = (hostname: string): boolean =>
  hostname.length <= 253 &&
  isIP(hostname.replace(/^\[|\]$/g, "")) === 0 &&
  /^(?:[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?\.)+[a-z0-9-]*[a-z][a-z0-9-]*$/.test(hostname) &&
  !LOCAL_SUFFIX.test(hostname);

/** An address the fetcher may ask, or null: https, its default port, a public name, no userinfo. */
export const publicSiteUrl = (value: string, base?: string): URL | null => {
  const url = URL.parse(value, base);

  return url !== null &&
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    isPublicName(url.hostname)
    ? url
    : null;
};
