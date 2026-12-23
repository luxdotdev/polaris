/** Settings (Paper MX-G) as data: the theme cards' copy and the Hosts and Motion rows' lines. */
import type { ConnectionState } from "@polaris/protocol";
import { Match } from "effect";
import { shortHostName } from "../home/model/format.ts";
import type { DarkTheme, MotionPreference, ThemeSource } from "../theme";

/** Appearance's choices, as the Desktop App's: System follows iOS, light by day. */
export const THEME_SOURCES: ReadonlyArray<{
  readonly source: ThemeSource;
  readonly label: string;
}> = [
  { source: "system", label: "System" },
  { source: "light", label: "Light" },
  { source: "dark", label: "Dark" },
];

/** The Light card's note: when light shows under the Appearance choice (desktop's LightCard). */
export const lightStatus = (source: ThemeSource): string =>
  Match.value(source).pipe(
    Match.when("system", () => "System · by day"),
    Match.when("light", () => "Always"),
    Match.when("dark", () => "Not in use"),
    Match.exhaustive
  );

/** The dark theme cards: used when Appearance is Dark, and by System at night. */
export const THEME_CARDS: ReadonlyArray<{
  readonly name: DarkTheme;
  readonly title: string;
  readonly caption: string;
}> = [
  { name: "midnight", title: "Midnight", caption: "True black" },
  { name: "moonlit", title: "Moonlit", caption: "Dark slate" },
];

export interface HostsLine {
  readonly names: string;
  /** "+ 2", the Hosts past the named ones; it stays in view when the names truncate. */
  readonly more: string | null;
  /** "1 reconnecting" in needs you's colour; null when every Host is fine. */
  readonly note: string | null;
}

const SHOWN = 2;

/** "vega-studio, attic-rpi" "+ 2" "1 reconnecting": the first names, the rest counted. */
export const hostsLine = (
  hosts: ReadonlyArray<{ readonly name: string; readonly state: ConnectionState }>
): HostsLine => {
  if (hosts.length === 0) return { names: "No hosts yet", more: null, note: null };

  const names = hosts.slice(0, SHOWN).map((host) => shortHostName(host.name));
  const rest = hosts.length - SHOWN;
  const count = (state: ConnectionState) => hosts.filter((host) => host.state === state).length;

  const notes = [
    [count("needs-attention"), "needs attention"],
    [count("reconnecting"), "reconnecting"],
    [count("offline"), "offline"],
  ] as const;

  const note = notes.find(([n]) => n > 0);

  return {
    names: names.join(", "),
    more: rest > 0 ? `+ ${rest}` : null,
    note: note === undefined ? null : `${note[0]} ${note[1]}`,
  };
};

export const MOTION_CHOICES: ReadonlyArray<{
  readonly motion: MotionPreference;
  readonly label: string;
}> = [
  { motion: "system", label: "Follow Reduce Motion" },
  { motion: "reduced", label: "Reduced" },
  { motion: "full", label: "Full" },
];

export const motionLine = (motion: MotionPreference): string =>
  Match.value(motion).pipe(
    Match.when("system", () => "Follows Reduce Motion"),
    Match.when("reduced", () => "Reduced, always"),
    Match.when("full", () => "Full, even with Reduce Motion on"),
    Match.exhaustive
  );

/** The Notifications row: the constellation switch kept from the host sheet (ENG-561). */
export const notificationsLine = (constellations: boolean): string =>
  constellations ? "When a constellation needs you: on" : "When a constellation needs you: off";

/** What each connected Host says of Developer Mode, for the read-only row. */
export interface HostDeveloperMode {
  readonly stored: boolean;
  readonly effective: boolean;
}

/** Developer Mode as the Hosts store it; the phone only shows it (ENG-709). */
export const developerModeLine = (modes: ReadonlyArray<HostDeveloperMode>): string => {
  if (modes.length === 0) return "Set in Polaris on your computer";

  if (modes.some((mode) => mode.stored)) return "On · set in Polaris on your computer";

  const tracing = modes.filter((mode) => mode.effective).length;

  return tracing === 0 ? "Off" : `On for dev builds (${tracing} of ${modes.length} hosts)`;
};
