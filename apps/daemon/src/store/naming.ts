/**
 * A GLOB finding an item's JSON that names `path`, or something in it: not `app` in `app.worktrees`.
 */
export const namingGlob = (path: string): string => {
  const text = JSON.stringify(path).slice(1, -1);

  return `*${text.replaceAll(/[*?[]/g, "[$&]")}[^A-Za-z0-9_.-]*`;
};

/**
 * The part of an item's JSON that says where it wrote: a command up to its output, which holds most
 * of the store's text and names paths it only read; a file tool's change; nothing of any other.
 */
export const WRITTEN_WHERE = `CASE
  WHEN data GLOB '{"_tag":"CommandExecution"*' THEN substr(data, 1, instr(data, '"output":"'))
  WHEN data GLOB '{"_tag":"FileChange"*' THEN data
  ELSE '' END`;
