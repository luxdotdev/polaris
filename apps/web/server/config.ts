export const origin = (text: string, protocol = "https:") => {
  const url = new URL(text);

  if (url.protocol !== protocol || url.origin !== text)
    throw new Error(`Expected a ${protocol} origin`);

  return text;
};

export const settings = () => ({
  app: origin(process.env.WEB_APP_ORIGIN ?? "https://app.polaris.lux.dev"),
  issuer: origin(process.env.ACCOUNT_SERVER_ORIGIN ?? "https://auth.polaris.lux.dev"),
  secret: process.env.WEB_APP_CLIENT_SECRET,
  fetch: (url: string, init: RequestInit) => fetch(url, init),
});

export type Settings = ReturnType<typeof settings>;

/** Never follow a discovery, token or API redirect with the BFF's credentials. */
export const requestAccount = (config: Settings, url: string, init: RequestInit) => {
  if (new URL(url).origin !== config.issuer) throw new Error("Unexpected Account Server origin");

  return config.fetch(url, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(10_000),
    cache: "no-store",
    redirect: "error",
  });
};
