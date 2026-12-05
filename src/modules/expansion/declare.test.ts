import { describe, expect, it } from 'vitest';
import { ConfigFiles } from '../../config/files.js';
import { settingLeaves } from '../../shared/modSettings.js';
import type { ModField } from '../../shared/types.js';
import { testFolder } from '../../testing.js';
import { modSettings, readSettings } from '../settings.js';
import catalog from './catalog.json' with { type: 'json' };
import { expansionPages, labelOf } from './declare.js';
import { EXPANSION_SETTINGS } from './expansion.js';

const { at, put } = testFolder();

/** ChatSettings.json as Expansion writes it: four spaces, no newline at the end */
const CHAT = `{
    "m_Version": 4,
    "EnableGlobalChat": 1,
    "EnablePartyChat": 1,
    "EnableTransportChat": 1,
    "EnableExpansionChat": 1,
    "ChatColors": {
        "SystemChatColor": "EB45EBFF",
        "AdminChatColor": "FF392BFF",
        "GlobalChatColor": "58C3FFFF",
        "DirectChatColor": "FFFFFFFF",
        "TransportChatColor": "FFCE09FF",
        "PartyChatColor": "0AFA7AFF",
        "TransmitterChatColor": "F9FF49FF",
        "StatusMessageColor": "4B77BEFF",
        "ActionMessageColor": "F7CA18FF",
        "FriendlyMessageColor": "2ECC71FF",
        "ImportantMessageColor": "F22613FF",
        "DefaultMessageColor": "FFFFFFFF"
    },
    "BlacklistedWords": []
}`;

const name = (path: string) => path.split('/').pop()!;

describe('Expansion pages from the catalogue', () => {
  it('make labels of keys', () => {
    expect(labelOf('EnableGlobalChat')).toBe('Enable global chat');
    expect(labelOf('m_Version')).toBe('Version');
    expect(labelOf('UseHUDColors')).toBe('Use HUD colors');
    expect(labelOf('ExpansionAndFence')).toBe('Expansion and fence');
  });

  it('declare every file of the catalogue whole, each value typed once', () => {
    const declaration = expansionPages(catalog.files.map((file) => ({ id: name(file.path), title: name(file.path), file: name(file.path) })));
    expect(() => modSettings('expansion', declaration)).not.toThrow();
    const fields = declaration.pages.flatMap((page) => page.sections.flatMap((section) => section.fields));
    const all = (list: ModField[]): ModField[] => list.flatMap((field) => [field, ...(field.kind === 'object' ? all(field.fields) : field.kind === 'table' ? field.columns : [])]);
    const kinds = new Set(all(fields).map((field) => field.kind));
    expect([...kinds].sort()).toEqual(['color', 'json', 'list', 'number', 'object', 'select', 'switch', 'table', 'text', 'vector']);
    // Signed ARGB numbers and RRGGBBAA strings are both colours.
    const compass = declaration.pages.find((page) => page.id === 'MapSettings.json')!.sections[0]!.fields.find((field) => field.path[0] === 'CompassColor');
    expect(compass).toMatchObject({ kind: 'color', format: 'argb-int' });
    expect(declaration.files['MapSettings.json']).toEqual({ path: 'expansion/settings/MapSettings.json', mission: true });
    expect(declaration.files['ChatSettings.json']).toEqual({ path: 'profiles/ExpansionMod/Settings/ChatSettings.json' });
  });

  it('show the chat page with its labels, every value described, and the logs file on its own page', () => {
    put('profiles/ExpansionMod/Settings/ChatSettings.json', CHAT);
    put('profiles/ExpansionMod/Settings/LogsSettings.json', '{\n    "m_Version": 8,\n    "Safezone": 1,\n    "Chat": 0\n}');
    const settings = readSettings(new ConfigFiles(at(), () => 'm'), 'm', EXPANSION_SETTINGS);
    // Pages of files the mod has not written yet stay, to say so; these two show their sections.
    const shown = settings.pages.filter((page) => page.sections.length > 0).map((page) => [page.title, page.sections.map((section) => section.title)]);
    expect(shown).toEqual([
      ['Chat & notifications', ['Channels', 'Colours', 'File']],
      ['Logs', ['Players', 'File']],
    ]);
    const leaves = settingLeaves(settings.pages);
    expect(leaves.filter((leaf) => leaf.file === 'ChatSettings.json' && leaf.field.undescribed)).toEqual([]);
    expect(leaves.find((leaf) => leaf.path.join('.') === 'ChatColors.DirectChatColor')!.field).toMatchObject({ label: 'Direct chat', kind: 'color', format: 'rgba' });
    expect(leaves.find((leaf) => leaf.file === 'LogsSettings.json' && leaf.path[0] === 'Chat')!.field).toMatchObject({ label: 'Write chat to the admin log', kind: 'switch' });
    expect(leaves.find((leaf) => leaf.path[0] === 'm_Version' && leaf.file === 'ChatSettings.json')!.field).toMatchObject({ readOnly: true });
  });
});
