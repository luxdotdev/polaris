import { onAnySurface } from "../theme/pairs.ts";
import { DIVIDER } from "../theme/reasons.ts";

const DEVICES = "devices/DevicesScreen.tsx";

export const DEVICES_PAIRS = [
  ...onAnySurface(DEVICES, "text", "text", ["textStrong", "textSubtle", "failedText"]),
  ...onAnySurface(DEVICES, "row dividers", "exempt", ["hairline"], { reason: DIVIDER }),
];
