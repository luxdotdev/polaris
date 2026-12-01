/** True for a Daemon's own OTLP ingestion endpoint: loopback, with its token in the path. */
export const isPolarisEndpoint = (value: string | undefined) => {
  if (value === undefined) return false;

  try {
    const url = new URL(value);

    return (
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
      /\/otlp\/[a-f0-9]{64}/.test(url.pathname)
    );
  } catch {
    return false;
  }
};
