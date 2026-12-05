/**
 * Transport settings a repository's own config never sets for automatic git: git-lfs's transfer
 * agents and extensions, `http.*`, a remote's proxy, and any remote helper (ENG-1164).
 */
import {
  type Entry,
  globalOptions,
  NO_HOOKS_PATH,
  type Pair,
  REPOSITORY_SCOPES,
} from "./settings.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** git-lfs runs these as commands, from git's config (it ignores them in `.lfsconfig`). */
const LFS_COMMAND =
  /^lfs\.(standalonetransferagent|customtransfer\..+\.(path|args)|extension\..+\.(clean|smudge))$/;

/** `http.<var>` and `http.<url>.<var>`: git lowercases the variable, not the URL. */
const HTTP = /^http\.(?:(.+)\.)?([^.]+)$/;

/** A remote's own proxy beats `http.proxy` (`remote.<name>.proxy`). */
const REMOTE_PROXY = /^remote\..+\.(proxy|proxyauthmethod)$/;

/** Variables that only tune a transfer, or can only make it stricter: the repository's stand. */
const HTTP_INERT = new Set([
  "lowspeedlimit",
  "lowspeedtime",
  "postbuffer",
  "maxrequests",
  "minsessions",
  "version",
  "useragent",
  "noepsv",
  "keepaliveidle",
  "keepaliveinterval",
  "keepalivecount",
  "maxretries",
  "retryafter",
  "maxretrytime",
  "pinnedpubkey",
  "sslbackend",
  "schannelusesslcainfo",
]);

/** Values that make git behave as if the variable were unset; a file holding no key or CA fails closed. */
const HTTP_NEUTRAL = new Map<string, string>(
  Object.entries({
    sslverify: "true",
    sslversion: "",
    sslcipherlist: "",
    ssltry: "false",
    sslcainfo: NO_HOOKS_PATH,
    sslcapath: NO_HOOKS_PATH,
    sslcert: NO_HOOKS_PATH,
    sslkey: NO_HOOKS_PATH,
    sslcerttype: "PEM",
    sslkeytype: "PEM",
    sslcertpasswordprotected: "false",
    schannelcheckrevoke: "true",
    proxyauthmethod: "anyauth",
    proxysslcert: NO_HOOKS_PATH,
    proxysslkey: NO_HOOKS_PATH,
    proxysslcainfo: NO_HOOKS_PATH,
    proxysslcertpasswordprotected: "false",
    cookiefile: "",
    savecookies: "false",
    followredirects: "initial",
    emptyauth: "auto",
    delegation: "none",
  })
);

/** An empty value resets these lists; the Host's own values follow. */
const HTTP_LIST = new Set(["extraheader", "curloptresolve"]);

/** The proxy git takes from the environment when no config names one (`http.c`). */
const envProxy = (url: string | undefined, base: Env): string => {
  const scheme =
    url?.toLowerCase().startsWith("http://") === true
      ? base.http_proxy
      : (base.https_proxy ?? base.HTTPS_PROXY);

  return scheme ?? base.all_proxy ?? base.ALL_PROXY ?? "";
};

const isRepository = (e: Entry) => REPOSITORY_SCOPES.has(e.scope);

/** The Host's own values for `key` (its system, global and command-line config), in order. */
const hostValues = (entries: ReadonlyArray<Entry>, key: string) =>
  entries.flatMap((e) => (e.key === key && !isRepository(e) ? [e.value] : []));

/** git-lfs's agents the repository names: the Host's own for the same key, else none. */
const lfsOverride = (entries: ReadonlyArray<Entry>, key: string): ReadonlyArray<Pair> => [
  [key, hostValues(entries, key).at(-1) ?? ""],
];

/** What the Host's config gives `http.<url>.<variable>`: the same key, else the bare `http.<variable>`. */
const hostHttp = (entries: ReadonlyArray<Entry>, key: string, variable: string, url?: string) => {
  const exact = hostValues(entries, key);

  return exact.length > 0 || url === undefined ? exact : hostValues(entries, `http.${variable}`);
};

const httpOverride = (
  entries: ReadonlyArray<Entry>,
  key: string,
  base: Env
): ReadonlyArray<Pair> => {
  const [, url, variable = ""] = HTTP.exec(key) ?? [];

  if (HTTP_INERT.has(variable)) return [];
  const host = hostHttp(entries, key, variable, url);

  if (HTTP_LIST.has(variable)) return [[key, ""], ...host.map((value): Pair => [key, value])];
  const neutral = variable === "proxy" ? envProxy(url, base) : (HTTP_NEUTRAL.get(variable) ?? "");

  return [[key, host.at(-1) ?? neutral]];
};

/** A remote's proxy the repository names: the Host's for that remote, else its `http.proxy`, else the environment's. */
const remoteProxyOverride = (
  entries: ReadonlyArray<Entry>,
  key: string,
  base: Env
): ReadonlyArray<Pair> => {
  const auth = key.endsWith(".proxyauthmethod");
  const host = hostValues(entries, key).at(-1);
  const http = hostValues(entries, auth ? "http.proxyauthmethod" : "http.proxy").at(-1);

  return [[key, host ?? http ?? (auth ? "anyauth" : envProxy(undefined, base))]];
};

const overrideFor = (entries: ReadonlyArray<Entry>, key: string, base: Env) => {
  if (LFS_COMMAND.test(key)) return lfsOverride(entries, key);

  if (HTTP.test(key)) return httpOverride(entries, key, base);

  return REMOTE_PROXY.test(key) ? remoteProxyOverride(entries, key, base) : [];
};

/** What overrides the transport settings the repository's own config names, once per key. */
export const transportOverrides = (
  entries: ReadonlyArray<Entry>,
  base: Env
): ReadonlyArray<Pair> => {
  const keys = new Set(entries.flatMap((e) => (isRepository(e) ? [e.key] : [])));

  return [...keys].flatMap((key) => overrideFor(entries, key, base));
};

/** Transports git may use, whatever any config allows: no `ext::`, no remote helper (`remote.<name>.vcs`, `<helper>::`). */
export const ALLOWED_PROTOCOLS = "file:git:ssh:http:https";

/**
 * Ours, whatever the environment held: `GIT_ALLOW_PROTOCOL` beats every `protocol.*` setting.
 * git-lfs downloads nothing: it would send the repository's `http.extraHeader` (ENG-1164).
 */
export const PROTOCOL_ENV = { GIT_ALLOW_PROTOCOL: ALLOWED_PROTOCOLS, GIT_LFS_SKIP_SMUDGE: "1" };

const REWRITE = /^url\..+\.(insteadof|pushinsteadof)$/;

/** Commands that reach a remote, where a rewrite picks the server. */
const NETWORK = new Set(["fetch", "pull", "push", "ls-remote", "clone", "lfs"]);

/** `git remote` subcommands that never contact a remote; any other is network git (fails closed). */
const REMOTE_LOCAL = new Set(["", "get-url", "set-url", "rename", "remove", "rm", "set-branches"]);

/** Whether `git remote <rest>` could reach a remote: `add -f` fetches, `-v update` updates. */
const remoteReaches = (rest: ReadonlyArray<string>) => {
  const sub = rest.find((a) => !a.startsWith("-")) ?? "";

  if (sub === "add") return rest.some((a) => a === "-f" || a === "--fetch");

  return !REMOTE_LOCAL.has(sub);
};

/** A repository rewrites remote URLs in its own config, which nothing can clear. */
export class GitUrlRewriteRefused extends Error {
  constructor() {
    super(
      "This repository's own git config rewrites remote URLs (url.<base>.insteadOf), which could " +
        "send a fetch and your credentials to another server. Polaris doesn't reach its remotes " +
        "on its own while it does; move the rewrite to your global config or remove it"
    );
  }
}

/** Rejects network git when the repository's own config rewrites URLs: an empty value can't clear them. */
export const refuseUrlRewrite = (entries: ReadonlyArray<Entry>, args: ReadonlyArray<string>) => {
  const i = globalOptions(args).length;
  const command = args[i] ?? "";
  const remote = command === "remote" && remoteReaches(args.slice(i + 1));

  if (!NETWORK.has(command) && !remote) return;

  if (entries.some((e) => isRepository(e) && REWRITE.test(e.key))) throw new GitUrlRewriteRefused();
};
