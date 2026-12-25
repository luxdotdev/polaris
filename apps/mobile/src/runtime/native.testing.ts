/**
 * What the one stand-in for the native packages (`native.preload.ts`) reads and records. A test
 * that changes it puts it back with `resetNative` in `afterEach`.
 */
const defaults = () => ({
  /** What iOS's `Settings.get` answers, by key. */
  settings: new Map<string, string>(),
  /** What VoiceOver was told, oldest first. */
  announced: new Array<string>(),
  /** The device's push key, made on first use; and how many were made. */
  // SAFETY: null until the app asks for it.
  pushKey: null as string | null,
  pushKeys: 0,
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
});

export const native = defaults();

export const resetNative = () => void Object.assign(native, defaults());
