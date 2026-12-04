import { useState, type RefObject } from 'react';
import type { EditorHandle } from '../../CodeEditor';
import { Banner, Button, CompareView } from '../../components';
import { CompareDialog } from '../../dialog';

interface EditorConflictProps {
  path: string;
  /** What changed elsewhere, and that saving replaces it */
  message: string;
  /** The text saved elsewhere, which the editor took as its saved text */
  saved: string;
  /** What the saved side is called in the comparison, e.g. "On the server" */
  savedLabel: string;
  editor: RefObject<EditorHandle | null>;
  /** Drops the typed text for the saved one; without it, there is no Reload */
  onReload?: () => void;
}

/**
 * A save of an editor's text refused because it changed elsewhere: the typed text stays, and this
 * banner says so, compares the two, and with `onReload` drops the typed text instead.
 */
export function EditorConflict({ path, message, saved, savedLabel, editor, onReload }: EditorConflictProps) {
  /** The text typed, as it was when Compare was pressed */
  const [comparing, setComparing] = useState<string>();
  return (
    <>
      <Banner kind="warn">
        <div className="row wrap">
          <span className="grow">{message}</span>
          <Button variant="ghost" onClick={() => setComparing(editor.current?.snapshot().text)}>
            Compare
          </Button>
          {onReload && (
            <Button variant="ghost" onClick={onReload}>
              Reload
            </Button>
          )}
        </div>
      </Banner>
      {comparing !== undefined && (
        <CompareDialog path={path} labels={[savedLabel, 'Yours']} onClose={() => setComparing(undefined)}>
          <CompareView path={path} current={saved} next={comparing} />
        </CompareDialog>
      )}
    </>
  );
}
