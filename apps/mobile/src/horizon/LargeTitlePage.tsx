/**
 * A page under a native large title (ADR 0145), such as those Settings opens: its list, then the
 * horizon over the list's foot, or behind it beside a rail.
 */
import type { ReactNode } from "react";
import { ScrollView, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Horizon } from "./index.tsx";
import { useTabFoot } from "./tab.tsx";

export const LargeTitlePage = ({
  extraBottom = 0,
  children,
}: {
  /** Room under the last row for something else that stands at the list's foot. */
  readonly extraBottom?: number;
  readonly children: ReactNode;
}) => {
  const insets = useSafeAreaInsets();
  const foot = useTabFoot(true);

  return (
    <>
      {/* The screen's first native child, or UIKit won't collapse the large title (ENG-1693). */}
      <ScrollView
        style={styles.fill}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingTop: 2,
          paddingLeft: insets.left,
          paddingRight: insets.right,
          paddingBottom: foot.contentBottom + extraBottom,
        }}
      >
        {children}
      </ScrollView>
      {foot.scene === "over" ? <Horizon /> : null}
    </>
  );
};

const styles = StyleSheet.create({ fill: { flex: 1 } });
