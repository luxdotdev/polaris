/** Keys for expo-secure-store, which allows only letters, digits, `.`, `-` and `_`; Host ids don't. */

/** FNV-1a. */
const fnv = (text: string): string => {
  let hash = 0x811c9dc5;

  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return hash.toString(16).padStart(8, "0");
};

/** `prefix`, then a hash of each part. */
export const storeKey = (prefix: string, ...parts: ReadonlyArray<string>): string =>
  [prefix, ...parts.map(fnv)].join(".");
