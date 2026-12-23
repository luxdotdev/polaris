/** OpenAPI 3.1 description of polaris.lux.dev's public HTTP endpoints, served at /openapi.json. */
import { DAEMON_PLATFORMS } from "../../app/api/daemon/_lib/index.ts";
import { docPages } from "../../components/docs/pages";
import { links, repo, site } from "../../components/links";

const json = (schema: string) => ({
  "application/json": { schema: { $ref: `#/components/schemas/${schema}` } },
});

const errorResponse = (description: string) => ({ description, content: json("ApiError") });

const markdown = (description: string) => ({
  description,
  content: { "text/markdown": { schema: { type: "string" } } },
});

const plain = (description: string) => ({
  description,
  content: { "text/plain": { schema: { type: "string" } } },
});

const redirect = (description: string) => ({
  description,
  headers: {
    Location: { description: "Where the file is.", schema: { type: "string", format: "uri" } },
  },
});

const versionParameter = {
  name: "version",
  in: "path",
  required: true,
  description: "A semantic version without a `v` prefix, such as 0.12.3.",
  schema: { type: "string", examples: ["0.12.3"] },
};

const channelParameter = {
  name: "channel",
  in: "query",
  required: false,
  description: "The release channel. Leave it out for stable.",
  schema: { type: "string", enum: ["stable", "nightly"], default: "stable" },
};

const installIdParameter = {
  name: "X-Polaris-Install-ID",
  in: "header",
  required: false,
  description:
    "The random install ID the Desktop App makes on first launch; never tied to an account. Leave it out to send none.",
  schema: { type: "string", format: "uuid" },
};

const windowsReleases = (arch: "x64" | "arm64") => ({
  get: {
    operationId: `getWindows${arch === "x64" ? "X64" : "Arm64"}Releases`,
    summary: `Squirrel.Windows RELEASES for Windows ${arch}`,
    description: `The Squirrel.Windows RELEASES file of the newest release when one is newer than {version}; 204 when the caller is current. The Windows Desktop App (${arch}) calls this.`,
    tags: ["Updates"],
    parameters: [versionParameter, channelParameter, installIdParameter],
    responses: {
      "200": plain(
        "The RELEASES file: one line per full package, with its SHA-1, URL and size. `X-Polaris-SHA256` carries the package's SHA-256."
      ),
      "204": { description: "The caller has the newest release." },
      "400": errorResponse("A malformed version or an unknown channel."),
      "503": errorResponse("GitHub could not be reached; retry after Retry-After."),
    },
  },
});

const paths = {
  "/api/update/darwin-arm64/{version}": {
    get: {
      operationId: "getMacUpdate",
      summary: "Check for a macOS Desktop App update",
      description:
        "Squirrel.Mac's update check: the newest release's ZIP when it is newer than {version}; 204 when the caller is current. Never offers an older version.",
      tags: ["Updates"],
      parameters: [versionParameter, channelParameter, installIdParameter],
      responses: {
        "200": { description: "A newer release.", content: json("MacUpdate") },
        "204": { description: "The caller has the newest release." },
        "400": errorResponse("A malformed version or an unknown channel."),
        "503": errorResponse("GitHub could not be reached; retry after Retry-After."),
      },
    },
  },
  "/api/update/win32-x64/{version}/RELEASES": windowsReleases("x64"),
  "/api/update/win32-arm64/{version}/RELEASES": windowsReleases("arm64"),
  "/api/daemon/{version}/{platform}": {
    get: {
      operationId: "downloadDaemon",
      summary: "Download a release's daemon",
      description:
        "Redirects to the daemon archive (polaris-daemon-<version>-<platform>.tar.gz) of a published release on GitHub. A host installs the daemon from here.",
      tags: ["Downloads"],
      parameters: [
        versionParameter,
        {
          name: "platform",
          in: "path",
          required: true,
          description: "The host's operating system and architecture.",
          schema: { type: "string", enum: [...DAEMON_PLATFORMS] },
        },
        {
          name: "client",
          in: "query",
          required: false,
          description: "The Desktop App's version, when it asks.",
          schema: { type: "string" },
        },
        {
          name: "via",
          in: "query",
          required: false,
          description: "Who downloads: the host itself, or the Desktop App for the host.",
          schema: { type: "string", enum: ["host", "client"] },
        },
        installIdParameter,
      ],
      responses: {
        "307": redirect("The archive on GitHub Releases."),
        "400": errorResponse("A malformed version."),
        "404": errorResponse("An unknown platform, or a development build that has no release."),
      },
    },
  },
  [links.download]: {
    get: {
      operationId: "downloadMac",
      summary: "Download the Desktop App for macOS",
      description:
        "Redirects to the newest stable release's DMG (Apple silicon), or to the releases page when there is none. With `Accept: text/markdown` it answers a short Markdown page about the download instead.",
      tags: ["Downloads"],
      responses: {
        "200": markdown("For `Accept: text/markdown`: where the download goes and what it needs."),
        "307": redirect("The DMG, or the releases page."),
      },
    },
  },
  [links.windows.detect]: {
    get: {
      operationId: "downloadWindows",
      summary: "Download the experimental Desktop App for Windows",
      description:
        "Redirects to the newest stable release's Windows installer. Without arch, the architecture comes from the browser's client hints or User-Agent. With `Accept: text/markdown` it answers a short Markdown page instead.",
      tags: ["Downloads"],
      parameters: [
        {
          name: "arch",
          in: "query",
          required: false,
          description: "The installer's architecture.",
          schema: { type: "string", enum: ["x64", "arm64"] },
        },
      ],
      responses: {
        "200": markdown("For `Accept: text/markdown`: where the download goes and what it needs."),
        "307": redirect("The installer, or the releases page."),
        "400": errorResponse("An arch other than x64 or arm64."),
      },
    },
  },
  "/llms.txt": {
    get: {
      operationId: "getLlmsTxt",
      summary: "What Polaris is, for agents",
      description:
        "llms.txt (llmstxt.org): a summary of Polaris and a link to every docs page as Markdown.",
      tags: ["Docs"],
      responses: { "200": plain("The llms.txt file.") },
    },
  },
  "/llms-full.txt": {
    get: {
      operationId: "getLlmsFullTxt",
      summary: "Every docs page in one file",
      description: "Every docs page as Markdown, in reading order.",
      tags: ["Docs"],
      responses: { "200": plain("The whole docs, as Markdown.") },
    },
  },
  "/docs/{slug}.md": {
    get: {
      operationId: "getDocMarkdown",
      summary: "One docs page as Markdown",
      description:
        "A docs page as Markdown. The same Markdown comes from /docs/{slug} with `Accept: text/markdown`.",
      tags: ["Docs"],
      parameters: [
        {
          name: "slug",
          in: "path",
          required: true,
          description: "The page's slug, as listed in /llms.txt.",
          schema: { type: "string", enum: docPages.map((page) => page.slug) },
        },
      ],
      responses: {
        "200": markdown("The page."),
        "404": markdown("There is no page with that slug; links to the docs index."),
      },
    },
  },
};

const schemas = {
  ApiError: {
    type: "object",
    description: "The body of every error from these endpoints.",
    required: ["error", "code", "fix", "docs"],
    properties: {
      error: { type: "string", description: "What went wrong." },
      code: {
        type: "string",
        description: "A stable reason to branch on.",
        enum: [
          "invalid_version",
          "invalid_channel",
          "invalid_arch",
          "unknown_platform",
          "unreleased_version",
          "release_unavailable",
          "not_found",
        ],
      },
      fix: { type: "string", description: "What to change before trying again." },
      docs: { type: "string", format: "uri", description: "This document." },
    },
  },
  MacUpdate: {
    type: "object",
    description: "Squirrel.Mac's update JSON.",
    required: ["url", "name", "notes", "pub_date"],
    properties: {
      url: { type: "string", format: "uri", description: "The release's ZIP on GitHub." },
      name: { type: "string", description: "The release's title." },
      notes: { type: "string", description: "The release notes, as Markdown." },
      pub_date: { type: "string", format: "date-time", description: "When it was published." },
    },
  },
};

/** The OpenAPI document; operations cover only routes anyone may call (not the relay's push or the email form). */
export function openApiDocument() {
  return {
    openapi: "3.1.0",
    info: {
      title: "Polaris site API",
      version: "1.0.0",
      summary: "Update checks, downloads and docs for the Polaris Desktop App.",
      description:
        "The public HTTP endpoints of polaris.lux.dev. Polaris itself runs on your own machines and has no hosted API: these endpoints serve the Desktop App's update checks, the downloads, and the docs as Markdown. Agents that drive Polaris use its CLI and the Polaris MCP on each host; see the docs.",
      license: { name: "Apache-2.0", identifier: "Apache-2.0" },
      contact: { name: "lux.dev LLC", url: `${site.origin}/contact` },
    },
    externalDocs: { description: "Polaris docs", url: `${site.origin}/docs` },
    servers: [{ url: site.origin }],
    tags: [
      { name: "Updates", description: "The Desktop App's update checks." },
      { name: "Downloads", description: "The Desktop App and the daemon." },
      { name: "Docs", description: "The docs as Markdown, for agents." },
    ],
    paths,
    components: { schemas },
    "x-source": repo,
  };
}
