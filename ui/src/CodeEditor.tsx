import { EditorView, keymap } from '@codemirror/view';
import CodeMirror from '@uiw/react-codemirror';
import { useMemo, useRef } from 'react';
import { appTheme, languageOf } from './codemirror';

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
    const saveKey = keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => (save.current(), true) }]);
    return [appTheme, saveKey, EditorView.contentAttributes.of({ 'aria-label': label }), ...languageOf(path)];
  }, [path, label]);

  return <CodeMirror className="editor" theme="dark" height="100%" value={value} extensions={extensions} onChange={onChange} />;
}
