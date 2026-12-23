/** The colour pairs hosts draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, pairsOf } from "../theme/pairs.ts";
import { BESIDE_WORDS, DECORATION } from "../theme/reasons.ts";

const HOST_SHEET = "hosts/HostSheet.tsx";

const HOSTS_SCREEN = "hosts/HostsScreen.tsx";

const STATE_DOT = "hosts/StateDot.tsx";

export const HOSTS_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(HOST_SHEET, "text", "text", [
    "textSubtle",
    "textDefault",
    "failedText",
    "needsYouText",
  ]),
  ...pairsOf(HOST_SHEET, "the switch, on", "symbol", ["panel"], ["textDefault"]),
  ...pairsOf(HOST_SHEET, "the switch, off", "symbol", ["textSubtle"], ["rowSelected"]),
  ...onAnySurface(HOSTS_SCREEN, "text", "text", [
    "textStrong",
    "textSubtle",
    "textDefault",
    "needsYouText",
  ]),
  ...onAnySurface(HOSTS_SCREEN, "marks", "symbol", ["textStrong"]),
  ...onAnySurface(HOSTS_SCREEN, "a row's chevron", "exempt", ["textFaint"], { reason: DECORATION }),
  ...onAnySurface(STATE_DOT, "the state line (`stateLineColour`)", "text", [
    "textSubtle",
    "needsYouText",
  ]),
  ...onAnySurface(STATE_DOT, "the state's dot", "exempt", ["textDefault", "needsYou"], {
    reason: BESIDE_WORDS,
  }),
];
