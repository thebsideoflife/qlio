/**
 * Joined titles: a title can sit under another one (parentTitleId), and its
 * verticals then show in that title's group on the home page. Chains resolve
 * to the top title; a missing parent (deleted) leaves the title on its own.
 */
interface Joinable {
  id: string;
  parentTitleId?: string | null;
}

export function titleRoot<T extends Joinable>(asset: T, byId: Map<string, T>): string {
  let current = asset;
  const seen = new Set<string>([asset.id]);
  while (current.parentTitleId) {
    const parent = byId.get(current.parentTitleId);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    current = parent;
  }
  return current.id;
}

/** Top titles in their given order, each with its joined titles after it. */
export function groupTitles<T extends Joinable>(assets: T[]): Array<{ root: T; members: T[] }> {
  const byId = new Map(assets.map((a) => [a.id, a]));
  const groups = new Map<string, { root: T; members: T[] }>();
  for (const a of assets) {
    const rootId = titleRoot(a, byId);
    if (!groups.has(rootId)) {
      const root = byId.get(rootId)!;
      groups.set(rootId, { root, members: [root] });
    }
    if (a.id !== rootId) groups.get(rootId)!.members.push(a);
  }
  return [...groups.values()];
}
