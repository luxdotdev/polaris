/**
 * A session row's swipe actions (ADR 0145): its menu's Pin from the leading edge and Archive
 * from the trailing one, as iOS Mail lays them out. Pure; the same items the long press offers.
 */
import type { Menu, MenuItem } from "../../menus/model.ts";

export interface SwipeActions {
  readonly leading: MenuItem | null;
  readonly trailing: MenuItem | null;
}

const find = (menu: Menu, id: string): MenuItem | null =>
  menu.flat().find((item) => item.id === id && !item.disabled) ?? null;

export const swipeActions = (menu: Menu): SwipeActions => ({
  leading: find(menu, "pin"),
  trailing: find(menu, "archive"),
});

/** The row's swipe actions as VoiceOver's actions rotor offers them, by item id. */
export const rotorActions = ({ leading, trailing }: SwipeActions) =>
  [leading, trailing].flatMap((item) =>
    item === null ? [] : [{ name: item.id, label: item.title }]
  );
