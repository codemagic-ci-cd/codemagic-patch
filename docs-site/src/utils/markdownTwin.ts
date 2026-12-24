/** Use index.md for directory URLs so each page has an addressable markdown copy. */
export function markdownTwinPath(permalink: string): string {
  return permalink.endsWith('/') ? `${permalink}index.md` : `${permalink}.md`;
}
