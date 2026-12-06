import type { ReactNode } from 'react';
import { plural } from '../../../../src/shared/format';
import { Button, CardHeader } from '../../components';
import { SaveIcon, type Icon } from '../../icons';
import { useUnsaved } from '../../navigation';

interface SettingsFormProps {
  title: ReactNode;
  icon?: Icon;
  /** Something differs from what is saved */
  dirty: boolean;
  /** A field has a problem; Save waits for it */
  invalid?: boolean;
  /** How many settings differ, shown in place of "Unsaved changes" */
  changes?: number;
  pending: boolean;
  /** The label of the save button, "Save" without */
  saveLabel?: string;
  onSave: () => void;
  /** Goes back to what is saved */
  onDiscard: () => void;
  children: ReactNode;
}

/**
 * A card of settings with Save and Discard in its header; Enter in a field saves too. The fields
 * are locked while saving, and leaving with unsaved changes asks first.
 */
export function SettingsForm({ title, icon, dirty, invalid = false, changes, pending, saveLabel = 'Save', onSave, onDiscard, children }: SettingsFormProps) {
  useUnsaved(dirty);
  const canSave = dirty && !invalid && !pending;

  return (
    <form
      className="card"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) onSave();
      }}
    >
      <CardHeader
        title={title}
        icon={icon}
        actions={
          <>
            {dirty && <span className="hint">{invalid ? 'Check the marked fields' : changes ? plural(changes, 'change') : 'Unsaved changes'}</span>}
            {dirty && (
              <Button variant="ghost" disabled={pending} onClick={onDiscard}>
                Discard
              </Button>
            )}
            <Button type="submit" variant="primary" icon={SaveIcon} disabled={!canSave}>
              {pending ? 'Saving …' : saveLabel}
            </Button>
          </>
        }
      />
      <fieldset className="plain form-body" disabled={pending}>
        {children}
      </fieldset>
    </form>
  );
}
