import { describe, expect, test } from "bun:test";
import { isPublicAddress, isPublicName, publicSiteUrl } from "./address.ts";

describe("isPublicAddress", () => {
  test.each([
    ["93.184.215.14"],
    ["100.63.255.255"],
    ["100.128.0.1"],
    ["172.15.0.1"],
    ["172.32.0.1"],
    ["223.255.255.255"],
    ["2606:4700::6810:84e5"],
    ["2a00:1450:4001:80b::200e"],
  ])("%s is on the internet", (address) => expect(isPublicAddress(address)).toBe(true));

  test.each([
    ["loopback", "127.0.0.1"],
    ["loopback, further in", "127.8.9.10"],
    ["this network", "0.0.0.0"],
    ["private", "10.1.2.3"],
    ["private", "172.16.0.1"],
    ["private", "172.31.255.255"],
    ["private", "192.168.1.1"],
    ["link-local, a cloud's metadata", "169.254.169.254"],
    ["CGNAT", "100.64.0.1"],
    ["CGNAT", "100.127.255.255"],
    ["multicast", "224.0.0.1"],
    ["broadcast", "255.255.255.255"],
    ["IPv6 loopback", "::1"],
    ["IPv6 unspecified", "::"],
    ["unique-local", "fd12:3456:789a::1"],
    ["link-local", "fe80::1"],
    ["link-local with a zone", "fe80::1%en0"],
    ["multicast", "ff02::1"],
    ["mapped IPv4", "::ffff:127.0.0.1"],
    ["mapped public IPv4", "::ffff:93.184.215.14"],
    ["mapped, in hex", "::ffff:7f00:1"],
    ["NAT64", "64:ff9b::7f00:1"],
    ["6to4 of loopback", "2002:7f00:1::"],
    ["Teredo", "2001:0:53aa:64c::1"],
    ["documentation", "2001:db8::1"],
    ["a name", "example.com"],
  ])("refuses %s: %s", (_, address) => expect(isPublicAddress(address)).toBe(false));
});

test.each([
  ["single label", "router"],
  ["localhost", "localhost"],
  ["under localhost", "app.localhost"],
  ["mDNS", "nas.local"],
  ["internal", "metadata.google.internal"],
  ["home network", "printer.home.arpa"],
  ["LAN", "nas.lan"],
  ["IPv4", "93.184.215.14"],
  ["IPv6", "[2606:4700::1]"],
  ["trailing dot", "example.com."],
  ["a path", "example.com/a"],
  ["a port", "example.com:22"],
  ["userinfo", "a@example.com"],
  ["empty label", "a..com"],
  ["empty", ""],
])("isPublicName refuses %s: %s", (_, name) => expect(isPublicName(name)).toBe(false));

test("isPublicName takes ordinary and internationalised names", () => {
  for (const name of ["example.com", "a.b-c.co.uk", "xn--bcher-kva.example", "x.xn--p1ai"])
    expect(isPublicName(name)).toBe(true);
});

test.each([
  ["http", "http://example.com/i.png"],
  ["another port", "https://example.com:8443/i.png"],
  ["credentials", "https://user:pass@example.com/i.png"],
  ["a user", "https://user@example.com/i.png"],
  ["an address in disguise", "https://0x7f.1/i.png"],
  ["an address as one number", "https://2130706433/"],
  ["another scheme", "file:///etc/passwd"],
  ["data", "data:image/png;base64,AAAA"],
])("publicSiteUrl refuses %s: %s", (_, url) => expect(publicSiteUrl(url)).toBeNull());

test("publicSiteUrl resolves against the page, and takes https on its own port", () => {
  expect(publicSiteUrl("../i.png", "https://example.com/a/b/")?.href).toBe(
    "https://example.com/a/i.png"
  );
  expect(publicSiteUrl("https://example.com:443/i.png")?.href).toBe("https://example.com/i.png");
  expect(publicSiteUrl("//evil.local/i.png", "https://example.com/")).toBeNull();
});
