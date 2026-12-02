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
 * The text with every comment, an unterminated one up to the end, replaced by as many spaces:
 * elements found in it lie at the same positions as in the original and never start or end in a comment.
 */
export function blankComments(xml: string): string {
  let result = '';
  let position = 0;
  for (let start = xml.indexOf('<!--'); start >= 0; start = xml.indexOf('<!--', position)) {
    const close = xml.indexOf('-->', start + 4);
    const end = close < 0 ? xml.length : close + 3;
    result += xml.slice(position, start) + ' '.repeat(end - start);
    position = end;
  }
  return result + xml.slice(position);
}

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

/** One element of a document: its position, the attributes in its opening tag and its content. */
interface Element {
  start: number;
  end: number;
  /** The opening tag between the name and `>`, e.g. ` name="Apple"` */
  head: string;
  /** Empty for a self-closing element */
  body: string;
}

/**
 * The complete `<tag ...>...</tag>` and `<tag .../>` elements of a text, in order. Elements of
 * this tag must not nest, as in every economy file. Comments are not skipped.
 */
export function elements(text: string, tag: string): Element[] {
  const opening = `<${tag}`;
  const closing = `</${tag}>`;
  const found: Element[] = [];
  /** Position of the next closing tag, -1 once there is none; only ever moves forward */
  let closeAt = 0;

  for (let start = text.indexOf(opening); start >= 0; ) {
    const headEnd = text.indexOf('>', start);
    if (headEnd < 0) break;
    // `<types` is not a `<type`.
    if (!/[\s/>]/.test(text[start + opening.length]!)) {
      start = text.indexOf(opening, start + opening.length);
      continue;
    }
    const selfClosing = text[headEnd - 1] === '/';
    let end = headEnd + 1;
    if (!selfClosing) {
      if (closeAt >= 0 && closeAt < headEnd) closeAt = text.indexOf(closing, headEnd);
      // Without a closing tag further on, only self-closing elements can still be complete.
      end = closeAt < 0 ? -1 : closeAt + closing.length;
    }
    if (end > 0) {
      const head = text.slice(start + opening.length, selfClosing ? headEnd - 1 : headEnd);
      found.push({ start, end, head, body: selfClosing ? '' : text.slice(headEnd + 1, closeAt) });
    }
    start = text.indexOf(opening, end > 0 ? end : headEnd + 1);
  }
  return found;
}

/** The value of an attribute in the opening tag of an element. */
export const attribute = (head: string, name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(head)?.[1];

/** The complete `<tag name="...">...</tag>` elements of a document, in document order. */
export function blocks(xml: string, tag: string): { name: string; text: string }[] {
  const text = withoutComments(xml);
  return elements(text, tag).flatMap(({ start, end, head }) => {
    const name = /^\s+name="([^"]+)"/.exec(head)?.[1];
    return name === undefined ? [] : [{ name, text: text.slice(start, end) }];
  });
}

/** Names of all `<tag name="...">` elements, including those that are commented out. */
export function mentionedNames(xml: string, tag: string): string[] {
  return [...xml.matchAll(new RegExp(`<${tag}\\s+name="([^"]+)"`, 'g'))].map((match) => match[1]!);
}

/** The same elements keyed by name. Of several with one name the last counts, as it does for the game. */
export function namedBlocks(xml: string, tag: string): Map<string, string> {
  return new Map(blocks(xml, tag).map((block) => [block.name, block.text]));
}
