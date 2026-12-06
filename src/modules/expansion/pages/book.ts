// Expansion's settings, Book: BookSettings.
import type { ExpansionPage, FieldOverride } from '../declare.js';

const INFO_TAB: FieldOverride['when'] = { path: 'EnableServerInfoTab', equals: [1], reason: 'Only with the server info tab on' };
const STATUS_TAB: FieldOverride['when'] = { path: 'EnableStatusTab', equals: [1], reason: 'Only with the status tab on' };

export const BOOK_PAGES: ExpansionPage[] = [
  {
    id: 'book',
    title: 'Book',
    file: 'BookSettings.json',
    sections: [
      {
        title: 'Book & tabs',
        fields: [
          'EnableBookMenu',
          'EnableStatusTab',
          'ShowHaBStats',
          'ShowPlayerFaction',
          'EnablePartyTab',
          'EnableTerritoryTab',
          'EnableServerRulesTab',
          'EnableServerInfoTab',
          'EnableCraftingRecipesTab',
          'CreateBookmarks',
        ],
      },
      { title: 'Rules', fields: ['RuleCategories'] },
      { title: 'Server info', fields: ['Descriptions', 'Links', 'DisplayServerSettingsInServerInfoTab', 'SettingCategories'] },
      { title: 'Crafting', fields: ['CraftingCategories'] },
    ],
    rest: 'File',
    fields: {
      EnableBookMenu: { label: 'Book', help: 'Expansion’s book, opened with a key: status, party, territory, rules, server info and crafting.' },
      EnableStatusTab: { label: 'Status tab', help: 'The player’s own stats.' },
      ShowHaBStats: { label: 'Heroes & Bandits stats', help: 'Only with the Heroes and Bandits mod.', when: STATUS_TAB },
      ShowPlayerFaction: { label: 'Show faction', when: STATUS_TAB },
      EnablePartyTab: {
        label: 'Party tab',
        when: { path: 'PartySettings.json:EnableParties', equals: [1], reason: 'Only with parties on (Map & party)' },
      },
      EnableTerritoryTab: { label: 'Territory tab' },
      EnableServerRulesTab: { label: 'Rules tab' },
      EnableServerInfoTab: { label: 'Server info tab' },
      EnableCraftingRecipesTab: { label: 'Crafting tab', help: 'Recipes with their ingredients, sorted into the categories below.' },
      CreateBookmarks: { label: 'Bookmarks', help: 'Expansion’s current scripts don’t read this.' },

      RuleCategories: {
        label: 'Rule groups',
        help: 'Each group has a name and its rules, each with a paragraph mark and a text.',
        when: { path: 'EnableServerRulesTab', equals: [1], reason: 'Only with the rules tab on' },
      },

      Descriptions: { label: 'Descriptions', help: 'Groups of text lines about the server.', when: INFO_TAB },
      Links: { label: 'Links', when: INFO_TAB, template: { Name: '', URL: '', IconName: 'Homepage', IconColor: -1 } },
      'Links[].Name': { label: 'Name' },
      'Links[].URL': { label: 'Address' },
      'Links[].IconName': { label: 'Icon', help: 'An Expansion icon name, e.g. Discord.' },
      'Links[].IconColor': { label: 'Icon colour' },
      DisplayServerSettingsInServerInfoTab: { label: 'Show settings', help: 'Lists the settings named below with their current values.', when: INFO_TAB },
      SettingCategories: {
        label: 'Settings shown',
        help: 'Groups of settings by their key, e.g. Expansion.Settings.Party.MaxMembersInParty.',
        when: { path: 'DisplayServerSettingsInServerInfoTab', equals: [1], reason: 'Only with “Show settings” on' },
      },

      CraftingCategories: {
        label: 'Categories',
        when: { path: 'EnableCraftingRecipesTab', equals: [1], reason: 'Only with the crafting tab on' },
        template: { CategoryName: '', Results: [] },
      },
      'CraftingCategories[].CategoryName': { label: 'Name' },
      'CraftingCategories[].Results': {
        label: 'Results',
        help: 'Class names of what the recipes make; one ending in _ takes the whole family (armband_). An empty list collects every recipe no other category takes.',
      },
    },
  },
];
