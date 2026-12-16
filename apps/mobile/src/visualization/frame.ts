/**
 * The WebView side of the zero-egress frame (ADR 0101): the tokens the app sends in, the theme
 * message it injects, and the navigation policy that lets only the document's own load through.
 */
import { FRAME_TOKEN_THEMES, type HostMessage } from "@polaris/visualization";
import type { ThemeName } from "../theme/index.ts";

/** The frame's color-scheme for the app's theme. */
export const frameScheme = (theme: ThemeName): "light" | "dark" =>
  theme === "light" ? "light" : "dark";

/** The kit's tokens for the app's theme, from V9's table (DESIGN.md, Visualizations → the kit). */
export const frameTokens = (theme: ThemeName) => FRAME_TOKEN_THEMES[theme];

/** Script that hands a message to the frame's kit as a `message` event with no source. */
export const hostMessageScript = (message: HostMessage): string =>
  `window.dispatchEvent(new MessageEvent("message", { data: ${JSON.stringify(message)} }));true;`;

export interface LoadRequest {
  readonly url: string;
}

/**
 * The frame's navigation policy: its own document (`about:blank`, the HTML string's URL) may load
 * until it has loaded once; every other request, and any later one, is refused.
 */
export const navigationPolicy = () => {
  let loaded = false;
  let refused = false;

  return {
    shouldStart: ({ url }: LoadRequest): boolean => {
      if (!loaded && url === "about:blank") return true;
      refused = true;

      return false;
    },
    loaded: () => {
      loaded = true;
    },
    /** True once the frame tried to go anywhere else. */
    get refused() {
      return refused;
    },
  };
};

/** WebRTC and capture APIs CSP doesn't govern, removed in every frame before any page script. */
const WEBRTC = [
  "RTCPeerConnection",
  "webkitRTCPeerConnection",
  "RTCDataChannel",
  "RTCSessionDescription",
  "RTCIceCandidate",
  "RTCRtpSender",
  "RTCRtpReceiver",
  "RTCRtpTransceiver",
];

export const LOCKDOWN_SCRIPT = `(function () {
  ${JSON.stringify(WEBRTC)}.forEach(function (name) {
    try { Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false }); } catch (error) {}
  });
  try { Object.defineProperty(navigator, "mediaDevices", { value: undefined, configurable: false }); } catch (error) {}
})();true;`;

/**
 * Which theme the frame shows, and when the app must send it: a document embeds one theme, and a
 * `pv:theme` sent while it loads may land before the kit listens or not at all, so a load that
 * injected any theme ends by sending the current one.
 */
export const frameThemeSync = (embedded: ThemeName) => {
  let shown = embedded;
  let loading = true;
  let injected = false;

  const send = (theme: ThemeName): ThemeName | null => {
    if (theme === shown) return null;
    shown = theme;

    return theme;
  };

  return {
    /** The document (again, after a reload) started loading with its embedded theme. */
    reloading: () => {
      shown = embedded;
      loading = true;
      injected = false;
    },
    /** The app's theme changed: the theme to send now, or null when the frame already shows it. */
    changed: (theme: ThemeName): ThemeName | null => {
      const next = send(theme);

      if (loading && next !== null) injected = true;

      return next;
    },
    /** The document finished loading: the theme to send when the frame may not show the app's. */
    loaded: (theme: ThemeName): ThemeName | null => {
      loading = false;

      if (!injected) return send(theme);

      injected = false;
      shown = theme;

      return theme;
    },
  };
};
