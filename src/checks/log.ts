import fs from 'node:fs';
import path from 'node:path';
import type { Finding, LogReport } from '../shared/types.js';

/** The economy reports its problems while loading, so the start of the log is enough. */
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_ITEMS = 200;

const TIMESTAMP = /^\s*\d\d:\d\d:\d\d(\.\d+)?\s+/;
/** Log decoration in front of an economy message: "!!! [CE][offlineDB] :: [WARNING] :: " */
const PREFIX = /^(!!!\s*)?(\[[^\]]+\])+\s*(::\s*)?(\[?WARNING\]?\s*::\s*)?/;
const QUOTED = /'([^']*)'|"([^"]*)"/g;
/**
 * Lines that describe the intended state: restarts are scheduled by the manager, so the mission
 * carries no shutdown message. The config check warns about the opposite case.
 */
const EXPECTED = [/No Shutdown message present/];

/**
 * Collects what the game itself complained about in a server log (.RPT): Central Economy
 * warnings and the reasons of script errors. Lines that differ only in a quoted name are
 * grouped, so "Type 'X' will be ignored" becomes one finding with all names.
 */
export function inspectLog(log: string): Finding[] {
  const groups = new Map<string, Finding & { count: number; items: string[] }>();

  for (const raw of log.split(/\r?\n/)) {
    const line = raw.replace(TIMESTAMP, '');
    const economy = line.includes('[CE]') && /!!!|WARNING|Failed/.test(line);
    const reason = line.startsWith('Reason: ');
    if ((!economy && !reason) || EXPECTED.some((pattern) => pattern.test(line))) continue;

    const text = reason ? line.slice('Reason: '.length).replace(/^\[::\w+\] :: \[ERROR\] :: /, '') : line.replace(PREFIX, '');
    const message = text.replace(QUOTED, '…');
    const group = groups.get(message) ?? { severity: reason || /Failed/.test(line) ? 'error' : 'warning', message, count: 0, items: [] };
    groups.set(message, group);
    group.count++;
    for (const [, single, double] of text.matchAll(QUOTED)) {
      const item = single ?? double!;
      if (group.items.length < MAX_ITEMS && !group.items.includes(item)) group.items.push(item);
    }
  }
  return [...groups.values()].sort((a, b) => b.count - a.count);
}

/** Findings of the newest server log in the profiles folder, or null before the first start. */
export function latestLogReport(profilesDir: string): LogReport | null {
  if (!fs.existsSync(profilesDir)) return null;
  const newest = fs
    .readdirSync(profilesDir)
    .filter((name) => name.toLowerCase().endsWith('.rpt'))
    .map((name) => ({ name, modified: fs.statSync(path.join(profilesDir, name)).mtime }))
    .sort((a, b) => b.modified.getTime() - a.modified.getTime())[0];
  if (!newest) return null;

  const file = fs.openSync(path.join(profilesDir, newest.name), 'r');
  try {
    const buffer = Buffer.alloc(MAX_BYTES);
    const length = fs.readSync(file, buffer, 0, MAX_BYTES, 0);
    return { file: newest.name, modifiedAt: newest.modified.toISOString(), findings: inspectLog(buffer.toString('utf8', 0, length)) };
  } finally {
    fs.closeSync(file);
  }
}
