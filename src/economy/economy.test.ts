import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { checkContent, checkModOrder } from '../checks/content.js';
import { ConfigFiles } from '../config/files.js';
import { DEFAULT_CONTENT } from '../config/defaults.js';
import type { ContentConfig } from '../config/schema.js';
import { fileKind, parseCeFolders, writeCeFolders } from './core.js';
import { Economy } from './economy.js';
import { blocks, rootElement, withoutComments } from './xml.js';

const CORE = `<?xml version="1.0" encoding="UTF-8"?>
<economycore>
\t<classes>
\t\t<rootclass name="Inventory_Base" /> <!-- keep me -->
\t</classes>
\t<!-- <ce folder="disabled"><file name="x.xml" type="types" /></ce> -->
\t<ce folder="extra">
\t\t<file name="Cars.xml" type="types" />
\t</ce>
</economycore>
`;

const types = (...names: string[]) => `<types>\n${names.map((name) => `<type name="${name}"><nominal>1</nominal></type>`).join('\n')}\n</types>`;

let root: string;
let files: ConfigFiles;
let content: ContentConfig;
const mission = 'empty.test';
const put = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), content);
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'dzm-'));
  files = new ConfigFiles(path.join(root, 'install'), () => content.mission);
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

  it('recognises what a file is by its root element', () => {
    expect(fileKind('<?xml version="1.0"?><!-- c --><types></types>')).toEqual({ type: 'types' });
    expect(fileKind('<variables></variables>')).toEqual({ type: 'globals' });
    expect(fileKind('<eventposdef></eventposdef>')).toEqual({ mergeInto: 'cfgeventspawns.xml' });
    expect(fileKind('<html></html>')).toBeNull();
  });
});

describe('Economy', () => {
  const economy = () => new Economy(files, () => content, (id) => path.join(root, 'workshop', id));

  it('lists registered files with their entry counts', () => {
    expect(economy().overview()).toEqual({
      groups: [{ folder: 'extra', title: 'extra', modId: null, shipped: [] }],
      files: [
        { folder: 'extra', name: 'Cars.xml', type: 'types', path: `mpmissions/${mission}/extra/Cars.xml`, exists: true, entries: 1 },
      ],
    });
  });

  it('adds a file with its detected type and removes it again', () => {
    expect(economy().addFile('mods/guns', 'guns_events.xml', '<events><event name="Crash"></event></events>')).toBe('events');
    expect(economy().overview().groups.map((group) => group.folder)).toEqual(['extra', 'mods/guns']);
    expect(files.list().map((file) => file.path)).toContain(`mpmissions/${mission}/mods/guns/guns_events.xml`);
    expect(fs.existsSync(path.join(root, 'install', `mpmissions/${mission}/mods/guns/guns_events.xml`))).toBe(true);

    economy().removeFile('mods/guns', 'guns_events.xml');
    expect(economy().overview().groups.map((group) => group.folder)).toEqual(['extra']);
    expect(files.list().map((file) => file.path)).not.toContain(`mpmissions/${mission}/mods/guns/guns_events.xml`);
    expect(fs.existsSync(path.join(root, 'install', `mpmissions/${mission}/mods`))).toBe(false);
  });

  it('refuses broken files and files that need merging by hand', () => {
    expect(() => economy().addFile('mods/x', 'types.xml', '<types><type name="A"></types>')).toThrow('not valid XML');
    expect(() => economy().addFile('mods/x', 'spawns.xml', '<eventposdef></eventposdef>')).toThrow('cfgeventspawns.xml');
    expect(() => economy().addFile('../x', 'types.xml', types('A'))).toThrow('Folder');
  });

  it('organises the files by mod and offers what a mod ships', () => {
    content.mods = [{ id: '1', name: 'guns', title: 'Guns' }];
    content.serverMods = [{ id: '2', name: 'tools' }];
    put('workshop/1/Extras/types.xml', types('Rifle', 'Pistol'));
    put('workshop/1/Extras/cfgeventspawns.xml', '<eventposdef></eventposdef>');
    put('workshop/1/readme.xml', '<html></html>');
    put('workshop/1/Addons/types.xml', types('Hidden'));
    put('workshop/1/keys/types.xml', types('Hidden'));
    economy().addFile('mods/removed', 'types.xml', types('Old'));

    expect(economy().overview().groups).toEqual([
      {
        folder: 'mods/guns',
        title: 'Guns',
        modId: '1',
        shipped: [
          { path: 'Extras/cfgeventspawns.xml', mergeInto: 'cfgeventspawns.xml' },
          { path: 'Extras/types.xml', type: 'types' },
        ],
      },
      { folder: 'mods/tools', title: 'tools', modId: '2', shipped: [] },
      { folder: 'extra', title: 'extra', modId: null, shipped: [] },
      { folder: 'mods/removed', title: 'mods/removed', modId: null, shipped: [] },
    ]);

    expect(economy().addShipped('1', 'Extras/types.xml')).toBe('types');
    const after = economy().overview();
    expect(after.groups[0]).toMatchObject({ shipped: [{ path: 'Extras/cfgeventspawns.xml' }] });
    // Files follow the order of their groups.
    expect(after.files.map((file) => [file.folder, file.name, file.entries])).toEqual([
      ['mods/guns', 'types.xml', 2],
      ['extra', 'Cars.xml', 1],
      ['mods/removed', 'types.xml', 1],
    ]);

    expect(() => economy().addShipped('1', 'Extras/cfgeventspawns.xml')).toThrow('Merge its entries into cfgeventspawns.xml');
    expect(() => economy().addShipped('1', '../2/types.xml')).toThrow('Invalid path');
    expect(() => economy().addShipped('9', 'types.xml')).toThrow('not in the mod list');
  });

  describe('moving a folder into a mod', () => {
    const core = () => files.text(`mpmissions/${mission}/cfgeconomycore.xml`)!;
    const exists = (file: string) => fs.existsSync(path.join(root, file));
    const failure = (action: () => unknown) => {
      try {
        action();
      } catch (error) {
        return error;
      }
      throw new Error('Expected a failure');
    };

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

    it('moves the files in the mission folder, registers them there in order and leaves nothing behind', () => {
      economy().addFile('mods/sahrani', 'Own.xml', types('Map'));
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
      expect(exists(`install/mpmissions/${mission}/extra`)).toBe(false);
      expect(economy().overview().groups.map((group) => group.folder)).toEqual(['mods/sahrani', 'other']);
    });

    it('takes the place of the old block when the mod has no files yet', () => {
      economy().moveFolder('other', '1');
      expect(parseCeFolders(core()).map((entry) => entry.folder)).toEqual(['extra', 'mods/sahrani', 'extra']);
      expect(files.list().map((file) => file.path)).toContain(`mpmissions/${mission}/mods/sahrani/types.xml`);
      expect(exists(`install/mpmissions/${mission}/other`)).toBe(false);
    });

    it('changes nothing when a file of that name is already in the mod', () => {
      economy().addFile('mods/sahrani', 'cars.xml', types('Jeep'));
      put(`install/mpmissions/${mission}/mods/sahrani/FOOD.xml`, '<events></events>');
      const before = { core: core(), files: files.list() };

      expect(failure(() => economy().moveFolder('extra', '1'))).toMatchObject({
        status: 409,
        message: 'Already in mods/sahrani: Cars.xml, Food.xml',
      });
      expect({ core: core(), files: files.list() }).toEqual(before);
      expect(exists(`install/mpmissions/${mission}/extra/Cars.xml`)).toBe(true);
    });

    it('refuses unknown folders and mods', () => {
      expect(failure(() => economy().moveFolder('nothing', '1'))).toMatchObject({ status: 404 });
      expect(failure(() => economy().moveFolder('extra', '9'))).toMatchObject({ status: 404 });
      economy().addFile('mods/sahrani', 'Own.xml', types('Map'));
      expect(failure(() => economy().moveFolder('mods/sahrani', '1'))).toMatchObject({ status: 400 });
    });
  });

  it('finds loot types of the installed stock missions that the mission lacks and adds them as a file', () => {
    expect(economy().vanillaReport()).toEqual({ references: [], missing: [] });
    expect(() => economy().addMissingVanilla()).toThrow('No stock mission');

    put('install/mpmissions/dayzOffline.chernarusplus/db/types.xml', types('Apple', 'pear', 'NewGun'));
    put('install/mpmissions/dayzOffline.sakhal/db/types.xml', '<types><type name="newgun"><nominal>9</nominal></type><type name="NewHat"></type></types>');
    put('install/mpmissions/dayzOffline.sakhal/cfgeconomycore.xml', CORE);
    expect(economy().vanillaReport()).toEqual({
      references: ['dayzOffline.chernarusplus', 'dayzOffline.sakhal'],
      missing: ['NewGun', 'NewHat'],
    });

    // A type that is commented out was left out on purpose and is not offered again.
    put(`install/mpmissions/${mission}/db/types.xml`, `${types('Apple', 'Pear')}<!-- <type name="NewHat"></type> -->`);
    expect(economy().vanillaReport().missing).toEqual(['NewGun']);
    put(`install/mpmissions/${mission}/db/types.xml`, types('Apple', 'Pear'));

    expect(economy().addMissingVanilla().count).toBe(2);
    expect(economy().vanillaReport().missing).toEqual([]);
    const added = economy().overview().files.at(-1)!;
    expect(added).toMatchObject({ folder: 'vanilla', type: 'types', entries: 2 });
    // The definition comes from the first reference that has the type.
    expect(files.text(added.path)).toContain('<type name="NewGun"><nominal>1</nominal></type>');

    // The instance's own mission is no reference.
    content.mission = 'dayzOffline.sakhal';
    expect(economy().vanillaReport().references).toEqual(['dayzOffline.chernarusplus']);
  });
});

describe('checkContent', () => {
  it('is quiet for a healthy mission', () => {
    // A blank line before the declaration is tolerated, as the game tolerates it.
    put(`install/mpmissions/${mission}/cfgweather.xml`, '\r\n  <?xml version="1.0"?>\r\n<weather></weather>');
    put(`install/mpmissions/${mission}/db/messages.xml`, '<messages><!-- <message><shutdown>1</shutdown></message> --></messages>');
    expect(checkContent(files, { ...DEFAULT_CONTENT, mission })).toEqual([]);
  });

  it('reports broken syntax, missing or misspelled economy files and duplicate types', () => {
    put(`install/mpmissions/${mission}/cfggameplay.json`, '{ "a": [1,] }');
    put(`install/mpmissions/${mission}/cfgweather.xml`, '<weather><fog></weather>');
    put(`install/mpmissions/${mission}/cfgeconomycore.xml`, writeCeFolders(CORE, [
      { folder: 'extra', files: [{ name: 'cars.xml', type: 'types' }, { name: 'gone.xml', type: 'types' }, { name: 'Dupes.xml', type: 'events' }] },
    ]));
    put(`install/mpmissions/${mission}/extra/Dupes.xml`, types('Apple'));
    put(`install/mpmissions/${mission}/db/messages.xml`, '<messages><message><deadline>240</deadline><shutdown>1</shutdown></message></messages>');

    const findings = checkContent(files, { ...DEFAULT_CONTENT, mission });
    const about = (file: string) => findings.find((finding) => finding.file?.endsWith(file))?.message;
    expect(about('cfggameplay.json')).toContain('Invalid JSON');
    expect(about('cfgweather.xml')).toContain('Invalid XML');
    expect(about('extra/cars.xml')).toContain('spelled');
    expect(about('extra/gone.xml')).toContain('does not exist');
    expect(about('extra/Dupes.xml')).toContain('Registered as "events"');
    expect(about('db/messages.xml')).toContain('shutdown message');

    put(`install/mpmissions/${mission}/cfgeconomycore.xml`, writeCeFolders(CORE, [{ folder: 'extra', files: [{ name: 'Dupes.xml', type: 'types' }] }]));
    put(`install/mpmissions/${mission}/db/types.xml`, types('Apple', 'Pear', 'Pear'));
    expect(checkContent(files, { ...DEFAULT_CONTENT, mission }).at(-1)).toMatchObject({
      severity: 'warning',
      items: ['Apple (db/types.xml, extra/Dupes.xml)', 'Pear (db/types.xml, db/types.xml)'],
    });
  });

  it('reports economy debug logs that are switched on, not the warnings that are on by default', () => {
    const defaults = `<defaults>
\t\t<default name="log_ce_loop" value="false"/>
\t\t<default name="log_ce_dynamicevent" value="true"/>
\t\t<default value="TRUE" name="log_storageinfo"/>
\t\t<!-- <default name="log_ce_zombie" value="true"/> -->
\t\t<default name="log_hivewarning" value="true"/>
\t</defaults>`;
    put(`install/mpmissions/${mission}/cfgeconomycore.xml`, CORE.replace('<classes>', `${defaults}\n\t<classes>`));
    expect(checkContent(files, { ...DEFAULT_CONTENT, mission })).toEqual([
      {
        severity: 'warning',
        file: `mpmissions/${mission}/cfgeconomycore.xml`,
        message: expect.stringContaining('switch them off after debugging'),
        items: ['log_ce_dynamicevent', 'log_storageinfo'],
      },
    ]);
  });
});

describe('checkModOrder', () => {
  it('reports required mods that are missing or loaded later', () => {
    const mods = [
      { id: '2', name: 'sahrani', title: 'Sahrani', requires: ['1'] },
      { id: '1', name: 'cf', title: 'CF' },
    ];
    expect(checkModOrder({ mods: [...mods].reverse(), serverMods: [] })).toEqual([]);
    expect(checkModOrder({ mods, serverMods: [{ id: '3', name: 'admin', requires: ['1', '9'] }] })).toEqual([
      { severity: 'warning', message: expect.stringContaining('not in the mod list'), items: ['admin requires Workshop item 9'] },
      { severity: 'warning', message: expect.stringContaining('loaded before'), items: ['Sahrani before CF'] },
    ]);
  });
});

describe('checkContent unknown flags', () => {
  it('reports flags of loot types that the limits definitions do not define', () => {
    put(`install/mpmissions/${mission}/cfglimitsdefinition.xml`, `<lists>
  <categories><category name="tools"/></categories>
  <tags><tag name="floor"/></tags>
  <usageflags><usage name="Military"/><!-- <usage name="Coast"/> --></usageflags>
  <valueflags><value name="Tier1"/></valueflags>
</lists>`);
    put(`install/mpmissions/${mission}/cfglimitsdefinitionuser.xml`, `<user_lists>
  <usageflags><user name="TownVillage"><usage name="Military"/></user></usageflags>
  <valueflags><user name="TierAll"><value name="Tier1"/></user></valueflags>
</user_lists>`);
    put(`install/mpmissions/${mission}/db/types.xml`, `<types>
  <type name="Knife"><category name="tools"/><tag name="floor"/><usage name="military"/><value name="Tier1"/><usage user="TownVillage"/><value user="TierAll"/></type>
</types>`);
    expect(checkContent(files, { ...DEFAULT_CONTENT, mission })).toEqual([]);

    put(`install/mpmissions/${mission}/extra/Cars.xml`, `<types>
  <type name="Sedan"><category name="vehicles"/><usage name="Coast"/><usage name="Town"/><value name="Tier9"/><tag name="shelves"/><usage user="TierAll"/></type>
</types>`);
    expect(checkContent(files, { ...DEFAULT_CONTENT, mission })).toEqual([
      expect.objectContaining({ message: expect.stringContaining('categories that cfglimitsdefinition.xml'), items: ['Sedan (vehicles)'] }),
      expect.objectContaining({ message: expect.stringContaining('usage flags'), items: ['Sedan (Coast)', 'Sedan (Town)'] }),
      expect.objectContaining({ message: expect.stringContaining('value flags'), items: ['Sedan (Tier9)'] }),
      expect.objectContaining({ message: expect.stringContaining('tags'), items: ['Sedan (shelves)'] }),
      expect.objectContaining({
        severity: 'warning',
        file: `mpmissions/${mission}/cfglimitsdefinitionuser.xml`,
        message: expect.stringContaining('user flags that cfglimitsdefinitionuser.xml'),
        items: ['Sedan (TierAll)'],
      }),
    ]);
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
