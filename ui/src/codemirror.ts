import { indentWithTab } from '@codemirror/commands';
import { cpp } from '@codemirror/lang-cpp';
import { json } from '@codemirror/lang-json';
import { xml } from '@codemirror/lang-xml';
import { EditorState, type Extension } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { EditorView, keymap } from '@codemirror/view';
import { basicSetup } from 'codemirror';

// Enforce Script (.c) and Arma-style .cfg files are close enough to C++ for highlighting.
const LANGUAGES: Record<string, () => Extension> = { xml, json, c: cpp, cfg: cpp };

/** Syntax highlighting for a file, by its extension. */
function languageOf(path: string): Extension[] {
  const language = LANGUAGES[path.split('.').pop()?.toLowerCase() ?? ''];
  return language ? [language()] : [];
}

/** Blends the dark theme into the app's own surface colours. */
const appTheme = EditorView.theme(
  {
    '&': { backgroundColor: 'var(--bg)', fontSize: 'var(--fs-code)' },
    '.cm-gutters': { backgroundColor: 'var(--bg)', borderRight: '1px solid var(--line)' },
    '.cm-scroller': { fontFamily: 'var(--mono)' },
  },
  { dark: true },
);

/**
 * What every editor of a file has: line numbers, search, folding and history, Tab indenting, the
 * app's dark theme and the file's highlighting. `readOnly` for a view that only shows the text.
 */
export function editorSetup(path: string, { readOnly = false } = {}): Extension[] {
  return [
    basicSetup,
    keymap.of([indentWithTab]),
    oneDark,
    appTheme,
    ...languageOf(path),
    ...(readOnly ? [EditorView.editable.of(false), EditorState.readOnly.of(true)] : []),
  ];
}
