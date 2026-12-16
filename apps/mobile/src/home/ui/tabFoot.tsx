/**
 * The bottom inset outside the tab bar, handed down past each tab's own safe area (NativeTabs gives
 * every tab one), so a tab can tell a bottom tab bar from a rail or sidebar (ENG-1693).
 */
import { createContext, type ReactNode, useContext } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { HORIZON_INSET } from "../../horizon/index.tsx";
import { type HomeFoot, homeFootOf } from "../model/foot.ts";

const OutsideBottom = createContext<number | null>(null);

/** Mounted above the tab bar: reads the window's bottom inset before a tab adds the bar's. */
export const TabFootProvider = ({ children }: { readonly children: ReactNode }) => (
  <OutsideBottom value={useSafeAreaInsets().bottom}>{children}</OutsideBottom>
);

/** Home's foot for this tab; without the provider it keeps the bottom tab bar's layout. */
export const useHomeFoot = (scene: boolean): HomeFoot =>
  homeFootOf({
    screenBottom: useSafeAreaInsets().bottom,
    windowBottom: useContext(OutsideBottom),
    scene,
    horizonInset: HORIZON_INSET,
  });
