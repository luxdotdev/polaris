/**
 * Links navigate or prefill a draft; never send or change a mode.
 * See docs/adr/0122-links-may-prefill-never-act.md.
 */
import { findDoc } from "@polaris/docs/pages";
import { HostId, SessionId, WorkspaceId } from "@polaris/protocol";
import { Option, Schema } from "effect";

export const DEEP_LINK_SCHEME = "polaris";

const MAX_LINK_LENGTH = 2048;

/** One path segment, decoded: not empty, no slash or control characters. */
const segment = <S extends Schema.Codec<string, string>>(id: S) =>
  id.check(Schema.isMaxLength(256), Schema.isPattern(/^[^/\p{Cc}]+$/u));

const decodeSegments = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Tuple([Schema.Literal("docs"), segment(Schema.String)]),
    Schema.Tuple([Schema.Literal("session"), segment(HostId), segment(SessionId)]),
    Schema.Tuple([Schema.Literal("workspace"), segment(HostId), segment(WorkspaceId)]),
  ])
);

export type DeepLink =
  | { readonly target: "docs"; readonly slug: string }
  | { readonly target: "session"; readonly hostId: HostId; readonly sessionId: SessionId }
  | { readonly target: "workspace"; readonly hostId: HostId; readonly workspaceId: WorkspaceId };

export type ParsedDeepLink = { readonly link: DeepLink } | { readonly ignored: string };

const ignored = (reason: string): ParsedDeepLink => ({ ignored: reason });

const decodeComponents = (parts: ReadonlyArray<string>): Option.Option<ReadonlyArray<string>> => {
  try {
    return Option.some(parts.map(decodeURIComponent));
  } catch {
    return Option.none();
  }
};

type Parts = { readonly parts: Array<string> } | { readonly ignored: string };

/** The URL's parts, `[target, hostId, id]`, or why the link isn't one Polaris opens. */
const partsOf = (text: string): Parts => {
  if (text.length > MAX_LINK_LENGTH) return { ignored: "too long" };

  if (!/^polaris:\/\//i.test(text)) {
    return { ignored: "not a polaris:// link" };
  }

  if (/\p{Cc}/u.test(text)) return { ignored: "control character" };

  if (/[?#]/.test(text)) return { ignored: "unexpected query or fragment" };

  // Preserve the original segments: URL parsing erases dot segments and raw controls.
  const [authority = "", ...path] = text.slice(`${DEEP_LINK_SCHEME}://`.length).split("/");

  // A percent-encoded authority ("%73ession") is refused, not decoded into a target.
  if (/[@:%]/.test(authority)) {
    return { ignored: "unexpected authority" };
  }

  // One trailing slash is tolerated: `polaris://session/h/s/`.
  if (path.at(-1) === "") path.pop();

  return { parts: [authority.toLowerCase(), ...path] };
};

/** Parses a link from the OS; unknown pages and unsupported shapes are ignored, with the reason. */
export const parseDeepLink = (text: string): ParsedDeepLink => {
  const parts = partsOf(text);

  if ("ignored" in parts) return parts;
  const decoded = decodeComponents(parts.parts);

  if (Option.isNone(decoded)) return ignored("malformed percent-encoding");
  const segments = decodeSegments(decoded.value);

  if (Option.isNone(segments)) return ignored("not a supported link");
  const value = segments.value;

  if (value[0] === "docs") {
    return findDoc(value[1]) === undefined
      ? ignored("unknown docs page")
      : { link: { target: "docs", slug: value[1] } };
  }

  return value[0] === "session"
    ? { link: { target: value[0], hostId: value[1], sessionId: value[2] } }
    : { link: { target: value[0], hostId: value[1], workspaceId: value[2] } };
};

/** The first `polaris://` argument: how Windows and Linux hand a link to the app. */
export const deepLinkArg = (argv: ReadonlyArray<string>): string | null =>
  argv.find((arg) => arg.toLowerCase().startsWith(`${DEEP_LINK_SCHEME}://`)) ?? null;
