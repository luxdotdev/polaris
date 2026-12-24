/**
 * A GLOB finding an item's JSON that names `path`, or something in it: not `app` in `app.worktrees`.
 */
export const namingGlob = (path: string): string => {
  const text = JSON.stringify(path).slice(1, -1);

  return `*${text.replaceAll(/[*?[]/g, "[$&]")}[^A-Za-z0-9_.-]*`;
};
