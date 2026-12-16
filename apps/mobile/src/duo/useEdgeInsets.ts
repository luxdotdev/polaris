/** The window's safe-area insets on the edges this half of the Duo touches, clear of occlusions. */
import { useContext } from "react";
import { useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Edges } from "./edges.ts";
import { paneInsets, type Rect } from "./posture.ts";
import { OcclusionsContext } from "./usePosture.ts";

export const useEdgeInsets = (rect: Rect): Edges =>
  paneInsets(rect, useWindowDimensions(), useSafeAreaInsets(), useContext(OcclusionsContext));
