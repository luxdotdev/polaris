import { Dither, type Harness } from "@polaris/ui";
import { createContext, useContext } from "react";

export type Hue = Harness | null;

export const WELL = "rounded-row border-hairline bg-surface-raised/50 border";

/** True under output whose Host is away: nothing there is live, so its marks stand still. */
export const StillContext = createContext(false);

/** Working's dither; still under `StillContext`, or when `still` says so. */
export const LiveMark = ({
  hue,
  still = false,
}: {
  readonly hue: Hue;
  readonly still?: boolean;
}) => {
  const stilled = useContext(StillContext) || still;

  return hue === null ? null : <Dither hue={hue} size={12} moving={!stilled} />;
};
