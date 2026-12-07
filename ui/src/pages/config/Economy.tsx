import { useState } from 'react';
import type { EconomyMod, EconomyOverview } from '../../../../src/shared/types';
import { api } from '../../api';
import { useLoad } from '../../async';
import { Badge, Card, Check, Empty, Field, Loaded } from '../../components';
import { ChestIcon } from '../../icons';
import { replaceRouteQuery, useRouteQuery } from '../../navigation';
import { AddFilesButton, FileTable, isReplaced, type Changed } from './economy/FileTable';
import { MiscCard } from './economy/MiscCard';

/** The name filter lives in the route query, so it is still set after opening a file and going back. */
function useNameFilter(): [string, (name: string) => void] {
  const name = useRouteQuery().get('name') ?? '';
  const change = (next: string) => replaceRouteQuery(new URLSearchParams(next ? { name: next } : {}));
  return [name, change];
}

/**
 * What needs attention in a mod's card: files it ships that are not loaded, unless a list of the
 * server's own replaces them or they are marked as not used, and registered files that are missing.
 */
const attentionOf = (mod: EconomyMod) => mod.shipped.filter((file) => !file.unused && !isReplaced(file)).length + mod.files.filter((file) => !file.exists).length;

/**
 * The economy files by owner: one card per mod that has or ships files, in load order, then Misc
 * for the files of no mod and the folders that are not sorted yet.
 */
export function Economy() {
  const economy = useLoad(api.economy);
  const { setData, reload } = economy;
  // Most changes answer with the new overview; one that does not is followed by a reload.
  const changed: Changed = (overview) => (overview ? setData(overview) : void reload());

  return (
    <div className="stack">
      <Loaded state={economy}>{(data) => <EconomyFiles data={data} onChanged={changed} />}</Loaded>
    </div>
  );
}

function EconomyFiles({ data, onChanged }: { data: EconomyOverview; onChanged: Changed }) {
  const [name, setName] = useNameFilter();
  // Files marked as not used are left out, so a mod's card shows what there still is to decide on.
  const [showUnused, setShowUnused] = useState(false);
  const filter = name.trim().toLowerCase();
  const matches = (file: string) => file.toLowerCase().includes(filter);
  const unusedCount = data.mods.reduce((sum, mod) => sum + mod.shipped.filter((file) => file.unused).length, 0);
  const listed = data.mods.map((mod) => ({ ...mod, shipped: mod.shipped.filter((file) => showUnused || !file.unused) }));
  const withFiles = listed.filter((mod) => mod.files.length > 0 || mod.shipped.length > 0);
  const without = listed.filter((mod) => !withFiles.includes(mod));
  const shown = withFiles
    .map((mod) => ({ ...mod, files: mod.files.filter((file) => matches(file.name)), shipped: mod.shipped.filter((file) => matches(file.path)) }))
    .filter((mod) => mod.files.length > 0 || mod.shipped.length > 0);

  return (
    <>
      <Field label="Filter files" width="m">
        <input type="search" placeholder="File name" value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
      {unusedCount > 0 && <Check label={`Show ${unusedCount} ${unusedCount === 1 ? 'file' : 'files'} marked as not used`} checked={showUnused} onChange={setShowUnused} />}
      {shown.map((mod) => (
        <ModCard key={mod.id} mod={mod} attention={attentionOf(withFiles.find((candidate) => candidate.id === mod.id)!)} onChanged={onChanged} />
      ))}
      {filter && withFiles.length > 0 && shown.length === 0 && (
        <Card>
          <Empty>No mod has a matching file</Empty>
        </Card>
      )}
      <MiscCard misc={data.misc} unsorted={data.unsorted} vanilla={data.vanilla} mods={data.mods} matches={matches} onChanged={onChanged} />
      {!filter && without.length > 0 && <p className="hint">No economy files: {without.map((mod) => mod.title).join(', ')}</p>}
    </>
  );
}

/** A mod's files and what its download ships, with the count of what needs attention in the header. */
function ModCard({ mod, attention, onChanged }: { mod: EconomyMod; attention: number; onChanged: Changed }) {
  return (
    <Card
      title={
        <>
          {mod.title} <span className="hint mono">{mod.folder}/</span>
          {attention > 0 && (
            <Badge tone="warn" title="Files not loaded, to merge by hand or missing">
              {attention}
            </Badge>
          )}
        </>
      }
      icon={ChestIcon}
      actions={<AddFilesButton modId={mod.id} onAdded={onChanged} />}
    >
      <FileTable folder={mod.folder} files={mod.files} modId={mod.id} shipped={mod.shipped} onChanged={onChanged} />
    </Card>
  );
}
