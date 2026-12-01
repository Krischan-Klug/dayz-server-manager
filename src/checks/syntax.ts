import { xmlError } from '../economy/xml.js';

export interface SyntaxProblem {
  line?: number;
  message: string;
}

function jsonError(text: string): SyntaxProblem | null {
  try {
    JSON.parse(text);
    return null;
  } catch (error) {
    const message = (error as Error).message.replace(/\s+/g, ' ');
    const line = /line (\d+)/.exec(message)?.[1];
    return { line: line ? Number(line) : undefined, message };
  }
}

/** The kinds of file whose syntax is checked, by extension. */
const CHECKED = { xml: xmlError, json: jsonError } as const;

/** The syntax problem of an XML or JSON file, by its name; null when it is fine or of another kind. */
export function syntaxError(file: string, text: string): (SyntaxProblem & { kind: 'XML' | 'JSON' }) | null {
  const extension = file.split('.').pop()?.toLowerCase();
  if (extension !== 'xml' && extension !== 'json') return null;
  const problem = CHECKED[extension](text);
  return problem && { ...problem, kind: extension === 'xml' ? 'XML' : 'JSON' };
}
