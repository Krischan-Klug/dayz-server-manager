import type { ModUpdate } from '../../../../src/shared/types';
import { Badge } from '../../components';

/** Where a mod's download stands against the latest version, or nothing when it is current. */
export function ModUpdateBadge({ update }: { update: ModUpdate }) {
  if (update.downloaded) {
    return (
      <Badge tone="muted" title="Loads with the next start">
        Downloaded
      </Badge>
    );
  }
  if (!update.installedAt) return <Badge tone="info">Not downloaded</Badge>;
  return update.available ? <Badge tone="warn">Update available</Badge> : null;
}
