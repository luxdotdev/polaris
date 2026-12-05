/** A heading's anchor on the site: lowercase, punctuation dropped (underscores and hyphens kept), spaces to hyphens. */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replaceAll(/[^a-z0-9_\s-]/g, "")
    .trim()
    .replaceAll(/\s+/g, "-");
}
