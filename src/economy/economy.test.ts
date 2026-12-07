import fs from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { ConfigFiles } from '../config/files.js';
import { DEFAULT_CONTENT } from '../shared/defaults.js';
import type { ContentConfig } from '../shared/types.js';
import { ECONOMY_CORE as CORE, testFolder, typesXml as types } from '../testing.js';
import { fileKind, parseCeFolders, writeCeFolders } from './core.js';
import { Economy } from './economy.js';
import { blocks, rootElement, withoutComments } from './xml.js';

const { at, put, text, exists } = testFolder();
let files: ConfigFiles;
let content: ContentConfig;
const mission = 'empty.test';

beforeEach(() => {
  files = new ConfigFiles(at('install'), () => content.mission);
  content = { ...DEFAULT_CONTENT, mission };
  put(`install/mpmissions/${mission}/cfgeconomycore.xml`, CORE);
  put(`install/mpmissions/${mission}/db/types.xml`, types('Apple', 'Pear'));
  put(`install/mpmissions/${mission}/extra/Cars.xml`, types('Sedan'));
});

describe('cfgeconomycore', () => {
  it('reads the registered files and ignores commented blocks', () => {
    expect(parseCeFolders(CORE)).toEqual([{ folder: 'extra', files: [{ name: 'Cars.xml', type: 'types' }] }]);
  });

  it('rewrites only the ce blocks', () => {
    const next = writeCeFolders(CORE, [{ folder: 'mods/guns', files: [{ name: 'types.xml', type: 'types' }] }, { folder: 'empty', files: [] }]);
    expect(parseCeFolders(next)).toEqual([{ folder: 'mods/guns', files: [{ name: 'types.xml', type: 'types' }] }]);
    expect(next).toContain('<rootclass name="Inventory_Base" /> <!-- keep me -->');
    expect(next.trimEnd().endsWith('</economycore>')).toBe(true);
    expect(writeCeFolders(next, parseCeFolders(next))).toBe(next);
  });

  /** The file without its `<ce>` blocks and the line ends: what must stay byte for byte. */
  const rest = (xml: string) => xml.replace(/^[ \t]*<ce folder="[^"]*">.*?<\/ce>\r?\n/gms, '');

  it('keeps commented-out blocks and everything else in the file as it is', () => {
    const next = writeCeFolders(CORE, [{ folder: 'extra', files: [] }, { folder: 'misc', files: [{ name: 'a.xml', type: 'types' }] }]);
    expect(next).toContain('<!-- <ce folder="disabled"><file name="x.xml" type="types" /></ce> -->');
    expect(rest(next)).toBe(rest(CORE));
    expect(parseCeFolders(next)).toEqual([{ folder: 'misc', files: [{ name: 'a.xml', type: 'types' }] }]);
  });

  it('never pairs a block opened in a comment with a closing tag outside it', () => {
    const core = '<economycore>\n\t<!-- disabled: <ce folder="old"> -->\n\t<ce folder="x">\n\t\t<file name="b.xml" type="types" />\n\t</ce>\n</economycore>\n';
    expect(parseCeFolders(core)).toEqual([{ folder: 'x', files: [{ name: 'b.xml', type: 'types' }] }]);
    const next = writeCeFolders(core, [{ folder: 'x', files: [{ name: 'b.xml', type: 'types' }, { name: 'c.xml', type: 'events' }] }]);
    expect(next).toBe(
      '<economycore>\n\t<!-- disabled: <ce folder="old"> -->\n\t<ce folder="x">\n\t\t<file name="b.xml" type="types" />\n\t\t<file name="c.xml" type="events" />\n\t</ce>\n</economycore>\n',
    );
  });

  it('keeps CRLF line ends', () => {
    const core = CORE.replaceAll('\n', '\r\n');
    const next = writeCeFolders(core, parseCeFolders(core));
    expect(next).toBe(core);
    expect(writeCeFolders(core, [{ folder: 'misc', files: [{ name: 'a.xml', type: 'types' }] }])).not.toMatch(/[^\r]\n/);
  });

  it('refuses to rewrite a block it cannot write back as it was', () => {
    const blocks = [
      `<ce folder='extra'><file name="Cars.xml" type="types" /></ce>`,
      `<ce folder="extra"><file name='Cars.xml' type="types" /></ce>`,
      `<ce folder="extra" mod="x"><file name="Cars.xml" type="types" /></ce>`,
      `<ce folder="extra"><!-- cars --><file name="Cars.xml" type="types" /></ce>`,
    ];
    for (const block of blocks) {
      const core = `<economycore>\n\t${block}\n</economycore>\n`;
      expect(() => writeCeFolders(core, parseCeFolders(core))).toThrow('cannot keep');
    }
  });

  it('refuses a result that is no valid XML', () => {
    expect(() => writeCeFolders('<economycore>\n<classes>\n</economycore>\n', [])).toThrow('would not be valid XML');
  });

  it('recognises what a file is by its root element', () => {
    expect(fileKind('<?xml version="1.0"?><!-- c --><types></types>')).toEqual({ type: 'types' });
    expect(fileKind('<variables></variables>')).toEqual({ type: 'globals' });
    expect(fileKind('<eventposdef></eventposdef>')).toEqual({ mergeInto: 'cfgeventspawns.xml' });
    expect(fileKind('<html></html>')).toBeNull();
  });
});

describe('Economy', () => {
  const economy = () =>
    new Economy(files, () => content, (id) => at(`workshop/${id}`), (next) => {
      content = next;
    });
  const misc = { folder: 'misc', files: [] };
  const noVanilla = { references: [], missing: [] };
  const failure = (action: () => unknown) => {
    try {
      action();
    } catch (error) {
      return error;
    }
    throw new Error('Expected a failure');
  };

  it('lists a registered folder that is neither a mod nor misc as unsorted, with entry counts', () => {
    expect(economy().overview()).toEqual({
      mods: [],
      misc,
      unsorted: [{ folder: 'extra', files: [{ name: 'Cars.xml', type: 'types', path: `mpmissions/${mission}/extra/Cars.xml`, exists: true, entries: 1 }] }],
      vanilla: noVanilla,
    });
  });

  it('adds a file to a mod or to misc with its detected type and removes it again', () => {
    content.mods = [{ id: '1', name: 'guns' }];
    expect(economy().addFile('1', 'guns_events.xml', '<events><event name="Crash"></event></events>')).toEqual({ type: 'events', folder: 'mods/guns' });
    expect(economy().addFile(null, 'loot.xml', types('Stone'))).toEqual({ type: 'types', folder: 'misc' });
    const overview = economy().overview();
    expect(overview.mods[0]!.files).toEqual([
      { name: 'guns_events.xml', type: 'events', path: `mpmissions/${mission}/mods/guns/guns_events.xml`, exists: true, entries: 1 },
    ]);
    expect(overview.misc.files.map((file) => file.name)).toEqual(['loot.xml']);
    expect(overview.unsorted.map((folder) => folder.folder)).toEqual(['extra']);

    economy().removeFile('mods/guns', 'guns_events.xml');
    expect(economy().overview().mods[0]!.files).toEqual([]);
    expect(fs.existsSync(at(`install/mpmissions/${mission}/mods`))).toBe(false);
    expect(failure(() => economy().addFile('9', 'x.xml', types('A')))).toMatchObject({ status: 404 });
  });

  it('marks a registered file that does not exist', () => {
    put(`install/mpmissions/${mission}/cfgeconomycore.xml`, writeCeFolders(CORE, [{ folder: 'misc', files: [{ name: 'gone.xml', type: 'types' }] }]));
    expect(economy().overview().misc.files).toEqual([
      { name: 'gone.xml', type: 'types', path: `mpmissions/${mission}/misc/gone.xml`, exists: false, entries: null },
    ]);
  });

  it('never replaces a file of the same name, registered or not, in any case', () => {
    content.mods = [{ id: '1', name: 'x' }];
    economy().addFile(null, 'Cars.xml', types('Truck'));
    expect(() => economy().addFile(null, 'cars.xml', types('Truck'))).toThrow('misc/cars.xml already exists');
    put(`install/mpmissions/${mission}/mods/x/Loose.xml`, types('Mine'));
    expect(() => economy().addFile('1', 'loose.xml', types('Truck'))).toThrow('already exists');
    expect(files.text(`mpmissions/${mission}/mods/x/Loose.xml`)).toBe(types('Mine'));
  });

  it('refuses every change before its first write while cfgeconomycore.xml has a block it cannot write back', () => {
    const core = `install/mpmissions/${mission}/cfgeconomycore.xml`;
    content.mods = [{ id: '1', name: 'guns' }];
    put('workshop/1/types.xml', types('Rifle'));
    put('install/mpmissions/dayzOffline.chernarusplus/db/types.xml', types('NewGun'));
    // A comment in the block: writing the block again would drop it.
    const commented = CORE.replace('<ce folder="extra">', '<ce folder="extra"><!-- cars -->');
    put(core, commented);
    const before = files.list();

    const adds = [
      () => economy().addFile(null, 'loot.xml', types('Stone')),
      () => economy().addShipped('1', 'types.xml'),
      () => economy().addMissingVanilla(),
    ];
    const changes = [...adds, () => economy().removeFile('extra', 'Cars.xml'), () => economy().moveFolder('extra', null)];
    for (const change of changes) expect(failure(change)).toMatchObject({ status: 409, message: expect.stringContaining('cannot keep') });
    expect(files.list()).toEqual(before);
    expect(text(core)).toBe(commented);

    // Once the block is fixed, no file left behind stands in the way of the same additions.
    put(core, CORE);
    for (const add of adds) add();
    expect(economy().overview()).toMatchObject({
      mods: [{ files: [{ name: 'types.xml' }] }],
      misc: { files: [{ name: 'loot.xml' }, { name: expect.stringMatching(/^vanilla_types_/) }] },
    });
  });

  it('reads a shipped file again only once it changed', () => {
    content.mods = [{ id: '1', name: 'guns' }];
    put('workshop/1/types.xml', types('Rifle'));
    const file = at('workshop/1/types.xml');
    const mtime = new Date('2026-12-01T10:00:00Z');
    fs.utimesSync(file, mtime, mtime);
    const shared = economy();
    expect(shared.overview().mods[0]!.shipped).toEqual([{ path: 'types.xml', type: 'types', entries: 1, replaced: false, unused: false }]);
    // Same time and size: taken from what was read before, even though the content is not a types file now.
    fs.writeFileSync(file, types('Rifle').replaceAll('type', 'xxxx'));
    fs.utimesSync(file, mtime, mtime);
    expect(shared.overview().mods[0]!.shipped).toEqual([{ path: 'types.xml', type: 'types', entries: 1, replaced: false, unused: false }]);
    fs.utimesSync(file, mtime, new Date(mtime.getTime() + 5000));
    expect(shared.overview().mods[0]!.shipped).toEqual([]);
  });

  it('marks shipped lists as replaced once the mod loads a list of its own of that type', () => {
    content.mods = [{ id: '1', name: 'gear' }];
    put('workshop/1/files/types_green.xml', types('GreenVest'));
    put('workshop/1/files/types_black.xml', types('BlackVest'));
    put('workshop/1/files/spawnable.xml', '<spawnabletypes><type name="GreenVest"></type></spawnabletypes>');
    put('workshop/1/files/cfgeventspawns.xml', '<eventposdef></eventposdef>');
    const shipped = () => economy().overview().mods[0]!.shipped;
    const replaced = () => Object.fromEntries(shipped().flatMap((file) => ('type' in file ? [[file.path, file.replaced]] : [])));

    expect(replaced()).toEqual({ 'files/spawnable.xml': false, 'files/types_black.xml': false, 'files/types_green.xml': false });

    // A shipped file added as it is replaces nothing: the others may be the rest of a set.
    economy().addShipped('1', 'files/types_green.xml');
    expect(replaced()).toEqual({ 'files/spawnable.xml': false, 'files/types_black.xml': false });

    // A list of the server's own replaces the shipped ones of its type, and only of its type.
    economy().addFile('1', 'gear_types.xml', types('GreenVest', 'BlackVest'));
    expect(replaced()).toEqual({ 'files/spawnable.xml': false, 'files/types_black.xml': true });
    expect(shipped()).toContainEqual({ path: 'files/cfgeventspawns.xml', mergeInto: 'cfgeventspawns.xml', unused: false });

    // Registered but gone, it replaces nothing.
    fs.rmSync(at(`install/mpmissions/${mission}/mods/gear/gear_types.xml`));
    expect(replaced()).toEqual({ 'files/spawnable.xml': false, 'files/types_black.xml': false });
  });

  it('keeps the files marked as not used on the mod, and only those of the mod that exist', () => {
    content.mods = [{ id: '1', name: 'heli' }];
    content.serverMods = [{ id: '2', name: 'other' }];
    put('workshop/1/Economy/types.xml', types('Heli'));
    put('workshop/1/Economy/cfgeventspawns.xml', '<eventposdef></eventposdef>');
    const shipped = () => Object.fromEntries(economy().overview().mods[0]!.shipped.map((file) => [file.path, file.unused]));

    economy().setUnused('1', 'Economy/types.xml', true);
    economy().setUnused('1', 'Economy/cfgeventspawns.xml', true);
    expect(content.mods[0]!.unusedEconomyFiles).toEqual(['Economy/cfgeventspawns.xml', 'Economy/types.xml']);
    expect(shipped()).toEqual({ 'Economy/types.xml': true, 'Economy/cfgeventspawns.xml': true });

    economy().setUnused('1', 'Economy/types.xml', false);
    expect(shipped()).toEqual({ 'Economy/types.xml': false, 'Economy/cfgeventspawns.xml': true });
    // A mark outlives its file, and can be taken back after it is gone.
    fs.rmSync(at('workshop/1/Economy/cfgeventspawns.xml'));
    economy().setUnused('1', 'Economy/cfgeventspawns.xml', false);
    expect(content.mods[0]).not.toHaveProperty('unusedEconomyFiles');

    expect(failure(() => economy().setUnused('1', 'Economy/gone.xml', true))).toMatchObject({ status: 404 });
    expect(failure(() => economy().setUnused('1', 'Economy/readme.txt', true))).toMatchObject({ status: 400 });
    expect(failure(() => economy().setUnused('3', 'Economy/types.xml', true))).toMatchObject({ status: 404 });
    expect(content.serverMods[0]).not.toHaveProperty('unusedEconomyFiles');
  });

  it('refuses broken files and files that need merging by hand', () => {
    expect(() => economy().addFile(null, 'types.xml', '<types><type name="A"></types>')).toThrow('not valid XML');
    expect(() => economy().addFile(null, 'spawns.xml', '<eventposdef></eventposdef>')).toThrow('cfgeventspawns.xml');
    expect(() => economy().addFile(null, '../types.xml', types('A'))).toThrow('expected an .xml file name');
  });

  it('lists every mod in load order with its files and what its download ships', () => {
    content.mods = [{ id: '1', name: 'guns', title: 'Guns' }];
    content.serverMods = [{ id: '2', name: 'tools' }];
    put('workshop/1/Extras/types.xml', types('Rifle', 'Pistol'));
    put('workshop/1/Extras/cfgeventspawns.xml', '<eventposdef></eventposdef>');
    put('workshop/1/readme.xml', '<html></html>');
    put('workshop/1/Addons/types.xml', types('Hidden'));
    put('workshop/1/keys/types.xml', types('Hidden'));
    // The folder of a mod that is no longer in the list is not that mod's any more.
    put(`install/mpmissions/${mission}/cfgeconomycore.xml`, writeCeFolders(CORE, [
      { folder: 'extra', files: [{ name: 'Cars.xml', type: 'types' }] },
      { folder: 'mods/removed', files: [{ name: 'types.xml', type: 'types' }] },
    ]));

    expect(economy().overview()).toMatchObject({
      mods: [
        {
          id: '1',
          title: 'Guns',
          folder: 'mods/guns',
          files: [],
          shipped: [
            { path: 'Extras/cfgeventspawns.xml', mergeInto: 'cfgeventspawns.xml' },
            { path: 'Extras/types.xml', type: 'types' },
          ],
        },
        { id: '2', title: 'tools', folder: 'mods/tools', files: [], shipped: [] },
      ],
      misc,
      unsorted: [{ folder: 'extra' }, { folder: 'mods/removed' }],
    });

    expect(economy().addShipped('1', 'Extras/types.xml')).toEqual({ type: 'types', title: 'Guns' });
    expect(() => economy().addShipped('1', 'Extras/types.xml')).toThrow('mods/guns/types.xml already exists');
    expect(economy().overview().mods[0]).toMatchObject({
      files: [{ name: 'types.xml', type: 'types', entries: 2 }],
      shipped: [{ path: 'Extras/cfgeventspawns.xml' }],
    });

    expect(() => economy().addShipped('1', 'Extras/cfgeventspawns.xml')).toThrow('Merge its entries into cfgeventspawns.xml');

    // A shipped file counts as added under another spelling of its name, as adding it again is refused.
    put('workshop/1/Extras/Guns_Events.xml', '<events><event name="Crash"></event></events>');
    economy().addFile('1', 'guns_events.xml', '<events><event name="Crash"></event></events>');
    expect(economy().overview().mods[0]!.shipped.map((file) => file.path)).toEqual(['Extras/cfgeventspawns.xml']);
    expect(() => economy().addShipped('1', 'Extras/Guns_Events.xml')).toThrow('already exists');
    expect(() => economy().addShipped('1', '../2/types.xml')).toThrow('Invalid path');
    expect(() => economy().addShipped('9', 'types.xml')).toThrow('not in the mod list');
  });

  it('previews a file before it is added: what it is, what is in it and what would refuse it, writing nothing', () => {
    content.mods = [{ id: '1', name: 'guns', title: 'Guns' }];
    put('workshop/1/Extras/types.xml', types('Rifle', 'Pistol'));
    put('workshop/1/Extras/cfgeventspawns.xml', '<eventposdef></eventposdef>');
    put('workshop/1/Extras/broken.xml', '<types><type name="A"></types>');
    put('workshop/1/Extras/model.bin', 'x');
    const core = () => text(`install/mpmissions/${mission}/cfgeconomycore.xml`);
    const before = core();

    expect(economy().previewShipped('1', 'Extras/types.xml')).toEqual({
      name: 'types.xml',
      kind: { type: 'types' },
      entries: 2,
      refusal: null,
      size: Buffer.byteLength(types('Rifle', 'Pistol')),
      text: types('Rifle', 'Pistol'),
      truncated: false,
    });
    // A file to merge by hand can be read, and says where its entries go.
    expect(economy().previewShipped('1', 'Extras/cfgeventspawns.xml')).toMatchObject({
      kind: { mergeInto: 'cfgeventspawns.xml' },
      entries: null,
      text: '<eventposdef></eventposdef>',
      refusal: expect.stringContaining('Merge its entries into cfgeventspawns.xml'),
    });
    expect(economy().previewShipped('1', 'Extras/broken.xml')).toMatchObject({ entries: null, refusal: expect.stringContaining('not valid XML (line') });

    // The same reasons an add is refused for, as long as nothing was added.
    expect(economy().previewFile(null, 'Cars.xml', types('A'))).toMatchObject({ kind: { type: 'types' }, entries: 1, refusal: null });
    expect(economy().previewFile('1', 'a b.xml', types('A'))).toMatchObject({ refusal: expect.stringContaining('expected an .xml file name') });
    expect(economy().previewFile('1', 'notes.xml', '<html></html>')).toMatchObject({ kind: null, refusal: expect.stringContaining('not an economy file') });
    expect(core()).toBe(before);
    expect(exists(`install/mpmissions/${mission}/mods/guns/types.xml`)).toBe(false);

    economy().addShipped('1', 'Extras/types.xml');
    expect(economy().previewShipped('1', 'Extras/types.xml')).toMatchObject({ refusal: expect.stringContaining('mods/guns/types.xml already exists') });

    // A long file is cut for the viewer, never for the add.
    put('workshop/1/Extras/long.xml', `<types>${'<type name="A"></type>'.repeat(30_000)}</types>`);
    const long = economy().previewShipped('1', 'Extras/long.xml');
    expect(long).toMatchObject({ truncated: true, refusal: null });
    expect(long.text).toHaveLength(400_000);
    expect(long.size).toBeGreaterThan(400_000);

    expect(() => economy().previewShipped('1', 'Extras/model.bin')).toThrow('Only XML');
    expect(() => economy().previewShipped('1', '../2/types.xml')).toThrow('Invalid path');
    expect(() => economy().previewShipped('1', 'Extras/missing.xml')).toThrow('File not found');
    expect(() => economy().previewShipped('9', 'types.xml')).toThrow('not in the mod list');
    expect(() => economy().previewFile('9', 'types.xml', types('A'))).toThrow('not in the mod list');
  });

  describe('moving a folder', () => {
    const core = () => files.text(`mpmissions/${mission}/cfgeconomycore.xml`)!;

    beforeEach(() => {
      content.mods = [{ id: '1', name: 'sahrani', title: 'Sahrani' }];
      // gone.xml is registered but does not exist.
      put(`install/mpmissions/${mission}/cfgeconomycore.xml`, writeCeFolders(CORE, [
        { folder: 'extra', files: [{ name: 'Cars.xml', type: 'types' }, { name: 'Food.xml', type: 'events' }] },
        { folder: 'other', files: [{ name: 'types.xml', type: 'types' }] },
        { folder: 'extra', files: [{ name: 'gone.xml', type: 'types' }] },
      ]));
      put(`install/mpmissions/${mission}/extra/Food.xml`, '<events><event name="Crash"></event></events>');
      put(`install/mpmissions/${mission}/other/types.xml`, types('Thing'));
    });

    it('moves the files into a mod, registers them there in order and leaves nothing behind', () => {
      economy().addFile('1', 'Own.xml', types('Map'));
      expect(economy().moveFolder('extra', '1')).toEqual({ folder: 'mods/sahrani', count: 3 });

      expect(parseCeFolders(core())).toEqual([
        { folder: 'other', files: [{ name: 'types.xml', type: 'types' }] },
        {
          folder: 'mods/sahrani',
          files: [
            { name: 'Own.xml', type: 'types' },
            { name: 'Cars.xml', type: 'types' },
            { name: 'Food.xml', type: 'events' },
            { name: 'gone.xml', type: 'types' },
          ],
        },
      ]);
      expect(files.text(`mpmissions/${mission}/mods/sahrani/Cars.xml`)).toBe(types('Sedan'));
      expect(exists(`install/mpmissions/${mission}/mods/sahrani/Food.xml`)).toBe(true);
      expect(exists(`install/mpmissions/${mission}/extra`)).toBe(false);
      expect(economy().overview().unsorted.map((folder) => folder.folder)).toEqual(['other']);
    });

    it('moves the files into misc, in place of the old block when misc has no files yet', () => {
      expect(economy().moveFolder('other', null)).toEqual({ folder: 'misc', count: 1 });
      expect(parseCeFolders(core()).map((entry) => entry.folder)).toEqual(['extra', 'misc', 'extra']);
      expect(economy().overview().misc.files.map((file) => file.name)).toEqual(['types.xml']);
      expect(exists(`install/mpmissions/${mission}/other`)).toBe(false);

      expect(economy().moveFolder('extra', null)).toEqual({ folder: 'misc', count: 3 });
      expect(economy().overview()).toMatchObject({ misc: { files: [{ name: 'types.xml' }, { name: 'Cars.xml' }, { name: 'Food.xml' }, { name: 'gone.xml' }] }, unsorted: [] });
    });

    it('changes nothing when a file of that name is already in the target', () => {
      economy().addFile('1', 'cars.xml', types('Jeep'));
      put(`install/mpmissions/${mission}/mods/sahrani/FOOD.xml`, '<events></events>');
      economy().addFile(null, 'TYPES.xml', types('Mine'));
      const before = { core: core(), files: files.list() };

      expect(failure(() => economy().moveFolder('extra', '1'))).toMatchObject({ status: 409, message: 'Already in mods/sahrani: Cars.xml, Food.xml' });
      expect(failure(() => economy().moveFolder('other', null))).toMatchObject({ status: 409, message: 'Already in misc: types.xml' });
      expect({ core: core(), files: files.list() }).toEqual(before);
      expect(exists(`install/mpmissions/${mission}/extra/Cars.xml`)).toBe(true);
    });

    it('refuses unknown folders and mods, and a folder into itself', () => {
      expect(failure(() => economy().moveFolder('nothing', '1'))).toMatchObject({ status: 404 });
      expect(failure(() => economy().moveFolder('extra', '9'))).toMatchObject({ status: 404 });
      economy().addFile('1', 'Own.xml', types('Map'));
      expect(failure(() => economy().moveFolder('mods/sahrani', '1'))).toMatchObject({ status: 400 });
      economy().addFile(null, 'Own.xml', types('Map'));
      expect(failure(() => economy().moveFolder('misc', null))).toMatchObject({ status: 400 });
    });
  });

  it('finds loot types of the installed stock missions that the mission lacks and adds them to misc', () => {
    const vanilla = () => economy().overview().vanilla;
    expect(vanilla()).toEqual(noVanilla);
    expect(() => economy().addMissingVanilla()).toThrow('No stock mission');

    put('install/mpmissions/dayzOffline.chernarusplus/db/types.xml', types('Apple', 'pear', 'NewGun'));
    put('install/mpmissions/dayzOffline.sakhal/db/types.xml', '<types><type name="newgun"><nominal>9</nominal></type><type name="NewHat"></type></types>');
    put('install/mpmissions/dayzOffline.sakhal/cfgeconomycore.xml', CORE);
    expect(vanilla()).toEqual({ references: ['dayzOffline.chernarusplus', 'dayzOffline.sakhal'], missing: ['NewGun', 'NewHat'] });

    // A type that is commented out was left out on purpose and is not offered again.
    put(`install/mpmissions/${mission}/db/types.xml`, `${types('Apple', 'Pear')}<!-- <type name="NewHat"></type> -->`);
    expect(vanilla().missing).toEqual(['NewGun']);
    put(`install/mpmissions/${mission}/db/types.xml`, types('Apple', 'Pear'));

    expect(economy().addMissingVanilla()).toEqual({ file: expect.stringMatching(/^misc\/vanilla_types_\d{4}-\d{2}-\d{2}\.xml$/), count: 2 });
    expect(vanilla().missing).toEqual([]);
    const added = economy().overview().misc.files.at(-1)!;
    expect(added).toMatchObject({ type: 'types', entries: 2 });
    // The definition comes from the first reference that has the type.
    expect(files.text(added.path)).toContain('<type name="NewGun"><nominal>1</nominal></type>');

    // A second run on the same day gets a file of its own and leaves the first as it is.
    const first = files.text(added.path);
    put('install/mpmissions/dayzOffline.chernarusplus/db/types.xml', types('Apple', 'pear', 'NewGun', 'Newer'));
    expect(economy().addMissingVanilla()).toEqual({ file: expect.stringMatching(/^misc\/vanilla_types_\d{4}-\d{2}-\d{2}_2\.xml$/), count: 1 });
    expect(files.text(added.path)).toBe(first);

    // The instance's own mission is no reference.
    content.mission = 'dayzOffline.sakhal';
    expect(vanilla().references).toEqual(['dayzOffline.chernarusplus']);
  });
});

describe('XML helpers', () => {
  it('find elements as before, in linear time on broken or hostile files', () => {
    const xml = `<types><!-- <type name="Gone"/> --><type name="A"><x/></type><type name="B"/><typex name="C"/><type name="D">open`;
    expect(blocks(xml, 'type')).toEqual([
      { name: 'A', text: '<type name="A"><x/></type>' },
      { name: 'B', text: '<type name="B"/>' },
    ]);
    expect(withoutComments('a<!--b-->c<!--d')).toBe('ac<!--d');
    expect(rootElement('<?xml version="1.0"?><!-- <x> --><types/>')).toBe('types');

    const started = Date.now();
    blocks('<type name="a">'.repeat(100_000), 'type');
    blocks(`${'<type name="a"/>'.repeat(50_000)}${'<type name="b">'.repeat(50_000)}`, 'type');
    withoutComments('<!--'.repeat(200_000));
    rootElement('<?'.repeat(200_000));
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
