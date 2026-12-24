/**
 * A Teammate's device name for the share log (ENG-952): text from another person's machine, so
 * it is one short line of visible characters. It labels a device and never identifies one.
 */

/** The most a name keeps, in code points. */
export const DEVICE_NAME_MAX = 64;

/** What is read of a longer one, in UTF-16 units: enough for a name behind some junk. */
const READ_MAX = 1024;

/** The name to show, or null when nothing visible is left of it. */
export const cleanDeviceName = (announced: string): string | null => {
  const line = announced
    .slice(0, READ_MAX)
    // Bidi and zero-width marks, blank letters and private or lone code units draw nothing true.
    .replace(/[\p{Cf}\p{Co}\p{Cs}\p{Cn}\p{Default_Ignorable_Code_Point}]/gu, "")
    .replace(/[\p{Cc}\p{Z}]+/gu, " ")
    // A letter carries a few marks in any script; a tower of them covers the lines around it.
    .replace(/(\p{M}{4})\p{M}+/gu, "$1")
    .trim();

  const name = Array.from(line).slice(0, DEVICE_NAME_MAX).join("").trimEnd();

  return name === "" ? null : name;
};
