import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONTENT } from '../config/defaults.js';
import { ConfigFiles } from '../config/files.js';
import { writeCeFolders } from '../economy/core.js';
import { ECONOMY_CORE as CORE, testFolder, typesXml as types } from '../testing.js';
import { checkContent, checkModOrder } from './content.js';

const { at, put } = testFolder();
const mission = 'empty.test';
let files: ConfigFiles;

beforeEach(() => {
  files = new ConfigFiles(at('install'), () => mission);
  put(`install/mpmissions/${mission}/cfgeconomycore.xml`, CORE);
  put(`install/mpmissions/${mission}/db/types.xml`, types('Apple', 'Pear'));
  put(`install/mpmissions/${mission}/extra/Cars.xml`, types('Sedan'));
});

describe('checkContent', () => {
  it('is quiet for a healthy mission', () => {
    // A blank line before the declaration is tolerated, as the game tolerates it.
    put(`install/mpmissions/${mission}/cfgweather.xml`, '\r\n  <?xml version="1.0"?>\r\n<weather></weather>');
    put(`install/mpmissions/${mission}/db/messages.xml`, '<messages><!-- <message><shutdown>1</shutdown></message> --></messages>');
    expect(checkContent(files, { ...DEFAULT_CONTENT, mission })).toEqual([]);
  });

  it('tells a missing mission folder from a mission without cfgeconomycore.xml', () => {
    expect(checkContent(files, { ...DEFAULT_CONTENT, mission: 'gone.test' })).toEqual([
      { severity: 'error', file: 'mpmissions/gone.test', message: 'Mission folder not found' },
    ]);
    put('install/mpmissions/bare.test/init.c', '');
    expect(checkContent(new ConfigFiles(at('install'), () => 'bare.test'), { ...DEFAULT_CONTENT, mission: 'bare.test' })).toEqual([
      { severity: 'error', file: 'mpmissions/bare.test/cfgeconomycore.xml', message: 'The mission has no cfgeconomycore.xml' },
    ]);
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
