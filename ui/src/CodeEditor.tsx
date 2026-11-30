import { cpp } from '@codemirror/lang-cpp';
import { json } from '@codemirror/lang-json';
import { xml } from '@codemirror/lang-xml';
import { EditorView, keymap } from '@codemirror/view';
import CodeMirror, { type Extension } from '@uiw/react-codemirror';
import { useMemo, useRef } from 'react';

// Enforce Script (.c) and Arma-style .cfg files are close enough to C++ for highlighting.
const LANGUAGES: Record<string, () => Extension> = { xml, json, c: cpp, cfg: cpp };

/** Blends the editor into the app's own surface colours. */
const appTheme = EditorView.theme(
  {
    '&': { backgroundColor: 'var(--bg)', fontSize: 'var(--fs-code)' },
    '.cm-gutters': { backgroundColor: 'var(--bg)', borderRight: '1px solid var(--line)' },
    '.cm-scroller': { fontFamily: 'var(--mono)' },
  },
  { dark: true },
);

interface Props {
  /** Accessible name of the text area */
  label: string;
  path: string;
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
}

/** Code editor with syntax highlighting, search (Ctrl+F), folding and Ctrl+S to save. Fills the height CSS gives `.editor`. */
export default function CodeEditor({ label, path, value, onChange, onSave }: Props) {
  const save = useRef(onSave);
  save.current = onSave;

  const extensions = useMemo(() => {
    const language = LANGUAGES[path.split('.').pop()?.toLowerCase() ?? ''];
    const saveKey = keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => (save.current(), true) }]);
    return [appTheme, saveKey, EditorView.contentAttributes.of({ 'aria-label': label }), ...(language ? [language()] : [])];
  }, [path, label]);

  return <CodeMirror className="editor" theme="dark" height="100%" value={value} extensions={extensions} onChange={onChange} />;
}
