/** OSC 7's `file://host/path`, as zsh, bash and fish report the working directory. */
export const cwdFromOsc7 = (data: string): string | null => {
  if (!data.startsWith("file://")) return null;
  const slash = data.indexOf("/", "file://".length);

  if (slash < 0) return null;

  try {
    return decodeURIComponent(data.slice(slash));
  } catch {
    return null;
  }
};
