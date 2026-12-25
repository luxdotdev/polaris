/** Favicons in the app: `nativeImage` for the pixels, the system proxy's say, and the file. */
import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Option, Schema } from "effect";
import { nativeImage, session } from "electron";
import type { IconCodec } from "./image.ts";
import { createFavicons, type FaviconFile, type Favicons } from "./index.ts";
import { siteGet, type SiteNetworkOptions, systemResolve } from "./network.ts";
import { siteIcon } from "./site.ts";

/** A site has this long for all of it: DNS, redirects, its front page and its icon. */
const SITE_MS = 10_000;

const fitted = (image: Electron.NativeImage, side: number) => {
  const { width, height } = image.getSize();

  if (width <= side && height <= side) return image;

  return image.resize({
    ...(width >= height ? { width: side } : { height: side }),
    quality: "best",
  });
};

export const nativeCodec: IconCodec = {
  decode: (bytes, side) => {
    const image = nativeImage.createFromBuffer(Buffer.from(bytes));

    if (image.isEmpty()) return null;
    const small = fitted(image, side);

    return { ...small.getSize(), bgra: small.toBitmap() };
  },
  encode: ({ width, height, bgra }, side) =>
    fitted(nativeImage.createFromBitmap(Buffer.from(bgra), { width, height }), side).toPNG(),
};

/** `<userData>/cache/favicons.json`: losing it costs only asking again. */
const faviconFile = (userData: string): FaviconFile => {
  const dir = join(userData, "cache");
  const path = join(dir, "favicons.json");

  return {
    read: () => readFile(path, "utf8").catch(() => null),
    write: async (text) => {
      await mkdir(dir, { recursive: true });
      await writeFile(`${path}.part`, text, { mode: 0o600 });
      await rename(`${path}.part`, path);
    },
  };
};

const StandIn = Schema.fromJsonString(
  Schema.Struct({ port: Schema.Number, caFile: Schema.String })
);

/** Every site as one server on this machine, for scripted runs (`POLARIS_DESKTOP_FAVICON_SITES`). */
const standInOf = (value: string | undefined): SiteNetworkOptions | null =>
  Option.match(Schema.decodeUnknownOption(StandIn)(value), {
    onNone: () => null,
    onSome: ({ port, caFile }) => ({
      resolve: async () => [{ address: "93.184.215.14", family: 4 }],
      direct: async () => true,
      standIn: { port, ca: readFileSync(caFile, "utf8") },
    }),
  });

const internet: SiteNetworkOptions = {
  resolve: systemResolve,
  direct: async (url) => (await session.defaultSession.resolveProxy(url)) === "DIRECT",
};

/** Smoke tests, screenshots and benchmarks ask no site: they are scripted, hidden, or both. */
const networkFor = (env: NodeJS.ProcessEnv): SiteNetworkOptions | null =>
  env.POLARIS_DESKTOP_SCRIPTED === "1" || env.POLARIS_DESKTOP_HIDDEN === "1"
    ? standInOf(env.POLARIS_DESKTOP_FAVICON_SITES)
    : internet;

export const openFavicons = (userData: string, env: NodeJS.ProcessEnv): Favicons => {
  const network = networkFor(env);
  const site = network === null ? null : siteIcon(siteGet(network), nativeCodec);

  return createFavicons({
    ask: site === null ? null : (host) => site(host, AbortSignal.timeout(SITE_MS)),
    file: faviconFile(userData),
  });
};
