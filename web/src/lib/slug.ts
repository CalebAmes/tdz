// Anchors for headings, made the way the usual markdown hosts make them, so a link written as
// "deploy.md#rollback" finds "## Rollback". Pure (unit-tested).

/** "Before you start!" → "before-you-start". Letters and digits of any script are kept. */
export function slugify(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s+/g, '-');
}

/** Hands out slugs that are unique on one page: the second "Notes" becomes "notes-1". */
export function createSlugger(): (heading: string) => string {
  const used = new Set<string>();
  return (heading) => {
    const base = slugify(heading) || 'section';
    let slug = base;
    for (let n = 1; used.has(slug); n++) slug = base + '-' + n;
    used.add(slug);
    return slug;
  };
}
