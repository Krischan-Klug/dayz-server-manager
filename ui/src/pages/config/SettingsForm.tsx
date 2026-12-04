import type { ReactNode } from 'react';
import { Banner, Button, CardHeader, classes } from '../../components';
import { SaveIcon, type Icon } from '../../icons';
import { useUnsaved } from '../../navigation';

interface SettingsFormProps {
  title: ReactNode;
  icon?: Icon;
  /** Something differs from what is saved */
  dirty: boolean;
  /** A field has a problem; Save waits for it */
  invalid?: boolean;
  pending: boolean;
  onSave: () => void;
  /** Goes back to what is saved */
  onDiscard: () => void;
  /** Why the last save failed, shown below the fields */
  error?: string;
  /** A row at the foot of the card, e.g. for a destructive action */
  footer?: ReactNode;
  className?: string;
  children: ReactNode;
}

/**
 * A card of settings with Save and Discard in its header; Enter in a field saves too. The fields
 * are locked while saving, and leaving with unsaved changes asks first.
 */
export function SettingsForm({ title, icon, dirty, invalid = false, pending, onSave, onDiscard, error, footer, className, children }: SettingsFormProps) {
  useUnsaved(dirty);
  const canSave = dirty && !invalid && !pending;

  return (
    <form
      className={classes('card', className)}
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
            {dirty && <span className="hint">{invalid ? 'Check the marked fields' : 'Unsaved changes'}</span>}
            {dirty && (
              <Button variant="ghost" disabled={pending} onClick={onDiscard}>
                Discard
              </Button>
            )}
            <Button type="submit" variant="primary" icon={SaveIcon} disabled={!canSave}>
              {pending ? 'Saving …' : 'Save'}
            </Button>
          </>
        }
      />
      <fieldset className="plain form-body" disabled={pending}>
        {children}
      </fieldset>
      {error && <Banner kind="error">{error}</Banner>}
      {footer && <div className="row card-foot">{footer}</div>}
    </form>
  );
}
