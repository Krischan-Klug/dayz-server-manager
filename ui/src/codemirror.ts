import { cpp } from '@codemirror/lang-cpp';
import { json } from '@codemirror/lang-json';
import { xml } from '@codemirror/lang-xml';
import { EditorView } from '@codemirror/view';
import type { Extension } from '@uiw/react-codemirror';

// Enforce Script (.c) and Arma-style .cfg files are close enough to C++ for highlighting.
const LANGUAGES: Record<string, () => Extension> = { xml, json, c: cpp, cfg: cpp };

/** Syntax highlighting for a file, by its extension. */
export function languageOf(path: string): Extension[] {
  const language = LANGUAGES[path.split('.').pop()?.toLowerCase() ?? ''];
  return language ? [language()] : [];
}

/** Blends the editor into the app's own surface colours. */
export const appTheme = EditorView.theme(
  {
    '&': { backgroundColor: 'var(--bg)', fontSize: 'var(--fs-code)' },
    '.cm-gutters': { backgroundColor: 'var(--bg)', borderRight: '1px solid var(--line)' },
    '.cm-scroller': { fontFamily: 'var(--mono)' },
  },
  { dark: true },
);
