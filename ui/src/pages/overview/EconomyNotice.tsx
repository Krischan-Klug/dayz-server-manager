import { api } from '../../api';
import { useLoad } from '../../async';
import { Banner } from '../../components';
import { useCan } from '../../session';

/**
 * One warning when a downloaded mod ships economy files that are not loaded yet, so they are not
 * missed until someone opens the Economy page. Silent while loading or on error: the Economy page
 * itself reports those.
 */
export function EconomyNotice() {
  const config = useCan('config');
  const economy = useLoad(async () => (config ? api.economy() : undefined), { key: config });
  if (!economy.data) return null;
  const mods = economy.data.mods
    // Shipped but not added, not marked as not used, and not replaced by the server's own list of that type.
    .map((mod) => ({ title: mod.title, count: mod.shipped.filter((file) => !file.unused && !('type' in file && file.replaced)).length }))
    .filter((mod) => mod.count > 0);
  const total = mods.reduce((sum, mod) => sum + mod.count, 0);
  if (total === 0) return null;
  return (
    <Banner kind="warn">
      {total} new economy {total === 1 ? 'file' : 'files'} shipped by {mods.map((mod) => mod.title).join(', ')} {total === 1 ? 'is' : 'are'} not loaded yet.{' '}
      <a href="#/config/economy">Review them</a>
    </Banner>
  );
}
