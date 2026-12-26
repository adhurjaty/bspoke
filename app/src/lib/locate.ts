type Space = { space: string; subgroups?: { space: string }[] };

/** The top-level group a space belongs to, and the subgroup when it's one. */
export function locate(groups: Space[], space: string): { top: string; sub?: string } | null {
  for (const g of groups) {
    if (g.space === space) return { top: g.space };
    if (g.subgroups?.some((s) => s.space === space)) return { top: g.space, sub: space };
  }
  return null;
}
