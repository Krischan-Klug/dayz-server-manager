import { EditorState, type Text } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { editorSetup } from './codemirror';

/** What the owner of an editor reads and resets; the text itself is never held in React state. */
export interface EditorHandle {
  /** The current text, and a function that marks exactly that text as saved */
  snapshot(): { text: string; saved: () => void };
  /** Replaces what counts as saved, as after a change elsewhere: shown at once unless there are unsaved changes */
  setSaved(text: string): void;
  /** Goes back to the saved text */
  discard(): void;
}

interface Props {
  /** Accessible name of the text area */
  label: string;
  path: string;
  /** The saved text the editor starts with; later changes of it are ignored */
  initial: string;
  handle: Ref<EditorHandle>;
  /** Called when the text starts or stops differing from the saved text */
  onDirty: (dirty: boolean) => void;
  onSave: () => void;
  /** Called with the text after every change, for an editor of a small value; leave it out for files */
  onChange?: (text: string) => void;
}

/**
 * Code editor with syntax highlighting, search (Ctrl+F), folding and Ctrl+S to save. Fills the
 * height CSS gives `.editor`. Typing does not re-render anything outside it, so large files stay fast.
 * Load it through `CodeEditor` of `components.tsx`, which loads this module on first use.
 */
export default function CodeEditor({ label, path, initial, handle, onDirty, onSave, onChange }: Props) {
  const parent = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  /** The saved document; edits share its structure, so comparing with it is cheap */
  const saved = useRef<Text>(null);
  const dirty = useRef(false);
  const callbacks = useRef({ onDirty, onSave, onChange });
  callbacks.current = { onDirty, onSave, onChange };
  const initialText = useRef(initial);

  const update = (doc: Text) => {
    const next = saved.current !== null && !doc.eq(saved.current);
    if (next === dirty.current) return;
    dirty.current = next;
    callbacks.current.onDirty(next);
  };

  useEffect(() => {
    const state = EditorState.create({
      doc: initialText.current,
      extensions: [
        ...editorSetup(path),
        EditorView.theme({ '&': { height: '100%' } }),
        keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => (callbacks.current.onSave(), true) }]),
        EditorView.contentAttributes.of({ 'aria-label': label }),
        EditorView.updateListener.of((change) => {
          if (!change.docChanged) return;
          update(change.state.doc);
          callbacks.current.onChange?.(change.state.doc.toString());
        }),
      ],
    });
    saved.current = state.doc;
    view.current = new EditorView({ state, parent: parent.current! });
    return () => view.current?.destroy();
    // Recreated only for another file; the owner keys the editor by file anyway.
  }, [path, label]);

  const discard = () => {
    const current = view.current!;
    current.dispatch({ changes: { from: 0, to: current.state.doc.length, insert: saved.current! } });
  };

  useImperativeHandle(handle, () => ({
    snapshot() {
      const doc = view.current!.state.doc;
      return {
        text: doc.toString(),
        saved: () => {
          saved.current = doc;
          update(view.current!.state.doc);
        },
      };
    },
    setSaved(text) {
      saved.current = EditorState.create({ doc: text }).doc;
      if (dirty.current) update(view.current!.state.doc);
      else discard();
    },
    discard,
  }));

  // The host fills `.editor` absolutely, so the editor's `height: 100%` has a definite height to
  // follow, also where `.editor` itself is only stretched by a flex layout.
  return (
    <div className="editor">
      <div ref={parent} className="editor-host" />
    </div>
  );
}
