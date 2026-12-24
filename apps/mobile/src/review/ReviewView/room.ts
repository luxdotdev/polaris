/**
 * Whether Send back's reply has room for the rest of Review around it. On a tall unfolded Duo the
 * review is the lower pane, and the keyboard leaves little of it (ENG-1791).
 */

/** The header, the whole action bar with its reply and a line of notice: about 58, 146 and 30. */
export const ROOM_FOR_ALL = 236;

/** Only the reply shows: the header, Send back and Accept wait until the keyboard is gone. */
export const replyAlone = ({
  replying,
  room,
}: {
  readonly replying: boolean;
  /** The height between the pane's top and the keyboard; null until laid out. */
  readonly room: number | null;
}): boolean => replying && room !== null && room < ROOM_FOR_ALL;
