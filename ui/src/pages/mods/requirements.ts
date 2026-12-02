import { messageOf } from '../../../../src/shared/format';
import type { ContentConfig, ModRef, WorkshopItem } from '../../../../src/shared/types';

/** The mods behind a Workshop link or id, as the manager resolves them. */
export type Resolve = (input: string) => Promise<WorkshopItem[]>;

/**
 * The mods behind a Workshop link or id, each preceded by the mods it requires that are not in
 * the list yet, resolved the same way. A requirement that cannot be resolved is reported in
 * `failed`; when nothing is new, it throws.
 */
export async function withRequirements(input: string, content: ContentConfig, resolve: Resolve) {
  const all = [...content.mods, ...content.serverMods];
  const present = new Set(all.map((mod) => mod.id));
  const names = new Set(all.map((mod) => mod.name));
  const added: { mod: ModRef; required: boolean }[] = [];
  const failed: string[] = [];
  const items = await resolve(input);

  const visit = async (item: WorkshopItem, required: boolean) => {
    if (present.has(item.id)) return;
    present.add(item.id);
    for (const dependency of item.requires) {
      if (present.has(dependency.id)) continue;
      try {
        for (const resolved of await resolve(dependency.id)) await visit(resolved, true);
      } catch (error) {
        failed.push(`${dependency.title}: ${messageOf(error)}`);
      }
    }
    // Two mods must never share a folder.
    const name = names.has(item.name) ? `${item.name}-${item.id}` : item.name;
    names.add(name);
    const requires = item.requires.map((dependency) => dependency.id);
    added.push({ mod: { id: item.id, name, title: item.title, ...(requires.length > 0 && { requires }) }, required });
  };
  for (const item of items) await visit(item, false);

  if (added.length === 0) throw new Error(`Already in the list: ${items.map((item) => item.title).join(', ')}`);
  return { added, failed };
}
