const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** An issuer the Host asks: an https origin, or http for an Account Server on this machine. */
export const isIssuerUrl = (issuer: string): boolean => {
  if (!URL.canParse(issuer)) return false;
  const url = new URL(issuer);

  if (url.origin !== issuer) return false;

  return url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
};
