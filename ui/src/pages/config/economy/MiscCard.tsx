import { useId, useState, type ReactNode } from 'react';
import { plural } from '../../../../../src/shared/format';
import type { EconomyFolder, EconomyMod, VanillaReport } from '../../../../../src/shared/types';
import { api } from '../../../api';
import { useAction } from '../../../async';
import { Badge, Button, Card, Empty, Help } from '../../../components';
import { useConfirm } from '../../../dialog';
import { ChestIcon, PlusIcon } from '../../../icons';
import { AddFilesButton, FileTable, type Changed } from './FileTable';

interface MiscCardProps {
  misc: EconomyFolder;
  unsorted: EconomyFolder[];
  vanilla: VanillaReport;
  /** The mods files can be moved to */
  mods: EconomyMod[];
  /** Keeps a file by its name; the filter of the page */
  matches: (name: string) => boolean;
  onChanged: Changed;
}

/**
 * The files that belong to no mod, the vanilla check, and every other folder cfgeconomycore.xml
 * registers, each to be moved into misc or into a mod.
 */
export function MiscCard({ misc, unsorted, vanilla, mods, matches, onChanged }: MiscCardProps) {
  const [showMissing, setShowMissing] = useState(false);
  const list = useId();
  const files = misc.files.filter((file) => matches(file.name));
  const folders = unsorted.map((folder) => ({ ...folder, files: folder.files.filter((file) => matches(file.name)) })).filter((folder) => folder.files.length > 0);

  return (
    <Card
      title={
        <>
          Misc <span className="hint mono">{misc.folder}/</span>
          <Help topic="Misc">Economy files that belong to no mod. Files of a mod go into its own card.</Help>
        </>
      }
      icon={ChestIcon}
      actions={
        <>
          <VanillaCheck vanilla={vanilla} list={list} open={showMissing} onToggle={() => setShowMissing(!showMissing)} onAdded={onChanged} />
          <AddFilesButton modId={null} onAdded={onChanged} />
        </>
      }
    >
      {showMissing && vanilla.missing.length > 0 && (
        <ul id={list} className="names mono bare-list">
          {vanilla.missing.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      )}
      {files.length > 0 ? (
        <FileTable folder={misc.folder} files={files} onChanged={onChanged} />
      ) : (
        <Empty>{misc.files.length > 0 ? 'No matching files' : 'No files'}</Empty>
      )}
      {folders.map((folder) => (
        <UnsortedFolder key={folder.folder} folder={folder} misc={misc.folder} mods={mods} onChanged={onChanged} />
      ))}
    </Card>
  );
}

interface VanillaCheckProps {
  vanilla: VanillaReport;
  /** The id of the list of missing items that the badge opens */
  list: string;
  open: boolean;
  onToggle: () => void;
  onAdded: Changed;
}

/** Whether the mission lacks loot types of the installed game version, with the action that adds them. */
function VanillaCheck({ vanilla: { references, missing }, list, open, onToggle, onAdded }: VanillaCheckProps) {
  const { run, pending } = useAction();
  const add = async () => {
    await run(async () => onAdded(await api.addVanilla()), 'Missing vanilla items added');
  };

  let status: ReactNode;
  if (references.length === 0) status = <span className="hint">No stock mission to compare with</span>;
  else if (missing.length === 0) status = <Badge tone="ok">No vanilla items missing</Badge>;
  else {
    status = (
      <>
        <button type="button" className="badge-toggle" aria-expanded={open} aria-controls={list} onClick={onToggle}>
          <Badge tone="warn">{plural(missing.length, 'vanilla item')} missing</Badge>
        </button>
        <Button variant="ghost" icon={PlusIcon} disabled={pending} onClick={() => void add()}>
          Add
        </Button>
      </>
    );
  }

  return (
    <>
      {status}
      <Help topic="Vanilla items">
        Compares the mission with the stock missions installed with the server, except its own. Adds the loot types it lacks,
        with their stock values, as a new file in misc.
      </Help>
    </>
  );
}

/** A registered folder that is neither a mod's nor misc, to be moved into one of them. */
function UnsortedFolder({ folder, misc, mods, onChanged }: { folder: EconomyFolder; misc: string; mods: EconomyMod[]; onChanged: Changed }) {
  const [modId, setModId] = useState('');
  const { run, pending } = useAction();
  const confirm = useConfirm();
  const target = mods.find((mod) => mod.id === modId);

  const move = async (to: { id: string | null; title: string; folder: string }) => {
    const confirmed = await confirm({
      title: `Move all files to ${to.title}?`,
      message: (
        <>
          <code>{folder.folder}/</code> → <code>{to.folder}/</code>, registered there in cfgeconomycore.xml.
        </>
      ),
      action: 'Move',
    });
    if (confirmed) await run(async () => onChanged(await api.moveEconomyFolder(folder.folder, to.id)), `Files moved to ${to.title}`);
  };

  return (
    <section className="strip">
      <div className="row wrap">
        <h3 className="row grow">
          <span className="mono">{folder.folder}/</span>
          <Badge tone="warn" title="Belongs neither to a mod nor to misc">
            Not sorted
          </Badge>
        </h3>
        <Button disabled={pending} onClick={() => void move({ id: null, title: 'Misc', folder: misc })}>
          Move to Misc
        </Button>
        {mods.length > 0 && (
          <>
            <select aria-label={`Mod to move ${folder.folder} to`} value={modId} onChange={(event) => setModId(event.target.value)}>
              <option value="">Move to mod …</option>
              {mods.map((mod) => (
                <option key={mod.id} value={mod.id}>
                  {mod.title}
                </option>
              ))}
            </select>
            <Button disabled={pending || !target} onClick={() => target && void move(target)}>
              Move
            </Button>
          </>
        )}
      </div>
      <FileTable folder={folder.folder} files={folder.files} onChanged={onChanged} />
    </section>
  );
}
