import { XMLValidator } from 'fast-xml-parser';

const COMMENT = /<!--[\s\S]*?-->/g;

export const withoutComments = (xml: string) => xml.replace(COMMENT, '');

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
  return /<([A-Za-z_][\w.-]*)/.exec(withoutComments(xml).replace(/<\?[\s\S]*?\?>/g, ''))?.[1] ?? null;
}

/** The complete `<tag name="...">...</tag>` elements of a document, in document order. */
export function blocks(xml: string, tag: string): { name: string; text: string }[] {
  const pattern = new RegExp(`<${tag}\\s+name="([^"]+)"[^>]*?(?:/>|>[\\s\\S]*?</${tag}>)`, 'g');
  return [...withoutComments(xml).matchAll(pattern)].map((match) => ({ name: match[1]!, text: match[0] }));
}

/** Names of all `<tag name="...">` elements, including those that are commented out. */
export function mentionedNames(xml: string, tag: string): string[] {
  return [...xml.matchAll(new RegExp(`<${tag}\\s+name="([^"]+)"`, 'g'))].map((match) => match[1]!);
}

/** The same elements keyed by name. Of several with one name the last counts, as it does for the game. */
export function namedBlocks(xml: string, tag: string): Map<string, string> {
  return new Map(blocks(xml, tag).map((block) => [block.name, block.text]));
}
