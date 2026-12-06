import fs from 'node:fs';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { describe, expect, it } from 'vitest';
import { LogFiles } from '../logfiles.js';
import type { ModuleId } from '../shared/modules.js';
import type { ChatMessage } from '../shared/types.js';
import { expansionChat } from '../modules/expansion/chat.js';
import { tempDir } from '../testing.js';
import { CHAT_LIMIT, ChatLogs, ChatParser, type ModuleChat } from './chat.js';

/** The chat formats of these modules */
const formatsOf = (modules: ModuleId[]): ModuleChat[] => (modules.includes('expansion') ? [{ module: 'expansion', read: expansionChat }] : []);

const ID = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde=';
const HEADER = ['', '', '*'.repeat(48), 'AdminLog started on 2026-12-05 at 23:59:58'];

/** The messages of these lines, read with these modules active. */
function parse(lines: string[], modules: ModuleId[] = ['expansion']): ChatMessage[] {
  const messages: ChatMessage[] = [];
  const parser = new ChatParser(formatsOf(modules), (message) => messages.push(message));
  lines.forEach((line) => parser.line(line));
  parser.flush();
  return messages;
}

describe('ChatParser', () => {
  it("reads the game's chat and the active modules' channels, without IDs", () => {
    const messages = parse([
      ...HEADER,
      `23:59:58 | Chat("Ann"(id=${ID})): hello there`,
      `23:59:59 | [Chat - Global]("Bob the 2nd"(id=${ID})): anyone (near)?`,
      `23:59:59 | Player "Bob" (id=${ID} pos=<1, 2, 3>) is connected`,
      `00:00:01 | [Chat - Team]("Cid"(id=${ID})): after midnight`,
    ]);
    expect(messages).toEqual([
      { at: '2026-12-05T23:59:58', name: 'Ann', text: 'hello there' },
      { at: '2026-12-05T23:59:59', channel: 'Global', module: 'expansion', name: 'Bob the 2nd', text: 'anyone (near)?' },
      { at: '2026-12-06T00:00:01', channel: 'Team', module: 'expansion', name: 'Cid', text: 'after midnight' },
    ]);
    expect(JSON.stringify(messages)).not.toContain(ID);
  });

  it("keeps one message where the game and a module both wrote it, the module's", () => {
    const game = `12:00:00 | Chat("Ann"(id=${ID})): hi`;
    const direct = `12:00:00 | [Chat - Direct]("Ann"(id=${ID})): hi`;
    const expected = [{ at: '12:00:00', channel: 'Direct', module: 'expansion', name: 'Ann', text: 'hi' }];
    expect(parse([game, direct])).toEqual(expected);
    expect(parse([direct, game])).toEqual(expected);
    // Another second, another channel or another text: two messages.
    expect(parse([game, `12:00:01 | [Chat - Direct]("Ann"(id=${ID})): hi`])).toHaveLength(2);
    expect(parse([game, `12:00:00 | [Chat - Global]("Ann"(id=${ID})): hi`])).toHaveLength(2);
    expect(parse([game, `12:00:00 | Chat("Ann"(id=${ID})): hi`])).toHaveLength(2);
  });

  it('ignores malformed lines, and module lines while the module is inactive', () => {
    const lines = [
      `Chat("Ann"(id=${ID})): no time`,
      `12:00:00 | Chat("Ann"): no id`,
      `12:00:00 | Chat("Ann"(id=${ID})): `,
      `12:00 | Chat("Ann"(id=${ID})): short time`,
      `12:00:00 | [Chat - Global]("Ann"(id=${ID})): from Expansion`,
    ];
    expect(parse(lines, [])).toEqual([]);
    expect(parse(lines).map((message) => message.text)).toEqual(['from Expansion']);
  });
});

describe('ChatLogs', () => {
  function logs() {
    const serverDir = tempDir();
    const profiles = path.join(serverDir, 'profiles');
    fs.mkdirSync(profiles);
    let modules: ModuleId[] = ['expansion'];
    const chat = new ChatLogs(new LogFiles(serverDir, () => new Date(Date.now() - 60_000).toISOString()), () => formatsOf(modules));
    const file = (name: string) => path.join(profiles, name);
    return { chat, file, setModules: (ids: ModuleId[]) => (modules = ids) };
  }

  it('lists the admin logs with their start and reads on where the last read ended', async () => {
    const { chat, file, setModules } = logs();
    fs.writeFileSync(file('DayZServer_x64.RPT'), 'not chat\n');
    const adm = file('DayZServer_2026-12-05_23-59-58.ADM');
    fs.writeFileSync(adm, `${HEADER.join('\r\n')}\r\n23:59:58 | Chat("Ann"(id=${ID})): one\r\n23:59:59 | [Chat - Global]("Bob"(id=${ID})): tw`);
    expect(await chat.runs()).toEqual([{ name: 'DayZServer_2026-12-05_23-59-58.ADM', started: '2026-12-05T23:59:58', current: true }]);

    // A line the game is still writing waits for its line break.
    expect(await chat.messages('DayZServer_2026-12-05_23-59-58.ADM')).toEqual({ messages: [{ at: '2026-12-05T23:59:58', name: 'Ann', text: 'one' }], truncated: false });
    fs.appendFileSync(adm, `o\r\n00:00:01 | Chat("Cid"(id=${ID})): three\r\n`);
    const later = await chat.messages('DayZServer_2026-12-05_23-59-58.ADM');
    expect(later.messages.map(({ at, text }) => `${at} ${text}`)).toEqual(['2026-12-05T23:59:58 one', '2026-12-05T23:59:59 two', '2026-12-06T00:00:01 three']);

    setModules([]);
    expect((await chat.messages('DayZServer_2026-12-05_23-59-58.ADM')).messages.map(({ text }) => text)).toEqual(['one', 'three']);

    expect(await text(await chat.text('DayZServer_2026-12-05_23-59-58.ADM'))).toBe('--- 2026-12-05 ---\n23:59:58 Ann: one\n--- 2026-12-06 ---\n00:00:01 Cid: three\n');
    setModules(['expansion']);
    expect(await text(await chat.text('DayZServer_2026-12-05_23-59-58.ADM'))).toContain('23:59:59 [Global] Bob: two\n');

    await expect(chat.messages('DayZServer_x64.RPT')).rejects.toMatchObject({ status: 404 });
    await expect(chat.messages('missing.ADM')).rejects.toMatchObject({ status: 404 });
  });

  it('lists the newest messages of a long chat and says that earlier ones are left out', async () => {
    const { chat, file } = logs();
    const lines = Array.from({ length: CHAT_LIMIT * 2 + 10 }, (_, index) => `12:00:00 | Chat("Ann"(id=${ID})): message ${index}`);
    fs.writeFileSync(file('run.ADM'), `${lines.join('\n')}\n`);
    const { messages, truncated } = await chat.messages('run.ADM');
    expect(truncated).toBe(true);
    expect(messages).toHaveLength(CHAT_LIMIT);
    expect(messages.at(-1)?.text).toBe(`message ${CHAT_LIMIT * 2 + 9}`);
    expect(messages[0]?.text).toBe(`message ${CHAT_LIMIT + 10}`);
  });
});
