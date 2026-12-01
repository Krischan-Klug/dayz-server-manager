import { XMLValidator } from 'fast-xml-parser';

/*
 * The helpers below scan with indexOf instead of lazy regular expressions: on broken or hostile
 * files, such as thousands of unterminated comments or elements, a lazy pattern retries from every
 * start position and takes quadratic time, which would block the event loop. These stay linear.
 */

/** Removes every `open ... close` section. An unterminated one stays in place, as text. */
function without(text: string, open: string, close: string): string {
  let result = '';
  let position = 0;
  for (let start = text.indexOf(open); start >= 0; start = text.indexOf(open, position)) {
    const end = text.indexOf(close, start + open.length);
    if (end < 0) break;
    result += text.slice(position, start);
    position = end + close.length;
  }
  return result + text.slice(position);
}

export const withoutComments = (xml: string) => without(xml, '<!--', '-->');

/**
 * The first well-formedness problem of an XML document, or null. Blank lines in front of the
 * XML declaration are let through: strictly invalid, but the game reads such files.
 */
export function xmlError(xml: string): { line: number; message: string } | null {
  const lead = /^﻿?\s*/.exec(xml)![0];
  const result = XMLValidator.validate(xml.slice(lead.length));
  if (result === true) return null;
  return { line: result.err.line + lead.split('\n').length - 1, message: result.err.msg };
}

/** Name of the document's root element. */
export function rootElement(xml: string): string | null {
  return /<([A-Za-z_][\w.-]*)/.exec(without(withoutComments(xml), '<?', '?>'))?.[1] ?? null;
}

/** The complete `<tag name="...">...</tag>` elements of a document, in document order. */
export function blocks(xml: string, tag: string): { name: string; text: string }[] {
  const text = withoutComments(xml);
  const opening = `<${tag}`;
  const closing = `</${tag}>`;
  const head = new RegExp(`^<${tag}\\s+name="([^"]+)"`);
  const found: { name: string; text: string }[] = [];
  /** Position of the next closing tag, -1 once there is none; only ever moves forward */
  let closeAt = 0;

  for (let start = text.indexOf(opening); start >= 0; ) {
    const headEnd = text.indexOf('>', start);
    if (headEnd < 0) break;
    const name = head.exec(text.slice(start, headEnd))?.[1];
    let end = headEnd + 1;
    if (name !== undefined && text[headEnd - 1] !== '/') {
      if (closeAt >= 0 && closeAt < headEnd) closeAt = text.indexOf(closing, headEnd);
      // Without a closing tag further on, only self-closing elements can still be complete.
      end = closeAt < 0 ? -1 : closeAt + closing.length;
    }
    if (name !== undefined && end > 0) found.push({ name, text: text.slice(start, end) });
    start = text.indexOf(opening, end > 0 ? end : headEnd + 1);
  }
  return found;
}

/** Names of all `<tag name="...">` elements, including those that are commented out. */
export function mentionedNames(xml: string, tag: string): string[] {
  return [...xml.matchAll(new RegExp(`<${tag}\\s+name="([^"]+)"`, 'g'))].map((match) => match[1]!);
}

/** The same elements keyed by name. Of several with one name the last counts, as it does for the game. */
export function namedBlocks(xml: string, tag: string): Map<string, string> {
  return new Map(blocks(xml, tag).map((block) => [block.name, block.text]));
}
