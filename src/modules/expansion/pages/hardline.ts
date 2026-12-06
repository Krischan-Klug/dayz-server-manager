// Expansion's settings, Hardline & quests: HardlineSettings (reputation and item rarity), QuestSettings.
// What each does is read from Expansion's hardline, market and quest scripts.
import type { ExpansionPage, FieldOverride } from '../declare.js';

const QUEST = 'QuestSettings.json';

/** Kills only count, the HUD only shows and the market only checks reputation with UseReputation on. */
const REPUTATION = { path: 'UseReputation', equals: [true], reason: 'Only with reputation on' };
/** The quest module stops before it loads anything while EnableQuests is off. */
const QUESTS = { path: `${QUEST}:EnableQuests`, equals: [true], reason: 'Only with quests on' };

const RARITIES = ['Poor', 'Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'Mythic', 'Exotic'];

/** A quest message's title and text */
const MESSAGES: Record<string, { label: string; help?: string }> = {
  QuestAccepted: { label: 'Accepted', help: '%1 is the quest.' },
  QuestCompleted: { label: 'Completed', help: 'All objectives done. %1 is the quest.' },
  QuestFailed: { label: 'Failed', help: '%1 is the quest.' },
  QuestCanceled: { label: 'Cancelled', help: '%1 is the quest.' },
  QuestTurnIn: { label: 'Turned in', help: '%1 is the quest.' },
  QuestObjectiveCompleted: { label: 'Objective done', help: '%1 is the objective, %2 the quest.' },
  QuestCooldown: { label: 'On cooldown', help: '%1 is the time left.' },
  QuestNotInGroup: { label: 'Not in a group', help: 'A group quest accepted alone.' },
  QuestNotGroupOwner: { label: 'Not the group owner' },
  AchievementCompleted: { label: 'Achievement', help: '%1 is the achievement.' },
};

const messageFields = Object.entries(MESSAGES).flatMap(([name, { label, help }]): [string, FieldOverride][] => [
  [`${QUEST}:${name}Title`, { label: `${label}: title`, help, when: QUESTS }],
  [`${QUEST}:${name}Text`, { label: `${label}: text`, when: QUESTS }],
]);

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export const HARDLINE_PAGES: ExpansionPage[] = [
  {
    id: 'hardline',
    title: 'Hardline & quests',
    file: 'HardlineSettings.json',
    also: [{ file: QUEST, rest: 'Quest file' }],
    sections: [
      {
        title: 'Reputation',
        help: 'Players gain reputation for kills and lose some when they die.',
        fields: ['UseReputation', 'ShowHardlineHUD', 'EntityReputation', 'ReputationLossOnDeath', 'MaxReputation'],
      },
      { title: 'Factions', fields: ['UseFactionReputation', 'EnableFactionPersistence'] },
      {
        title: 'Item rarity',
        help: 'Every item has a rarity; traders can ask for reputation to buy or sell rarer items.',
        fields: [
          'EnableItemRarity',
          'UseItemRarityOnInventoryIcons',
          'DefaultItemRarity',
          'ItemRarityParentSearch',
          'ItemRarity',
          'UseItemRarityForMarketPurchase',
          'UseItemRarityForMarketSell',
        ],
      },
      { title: 'Reputation needed by rarity', fields: RARITIES.map((rarity) => `${rarity}ItemRequirement`) },
      {
        title: 'Quests',
        fields: [`${QUEST}:EnableQuests`, `${QUEST}:MaxActiveQuests`, `${QUEST}:GroupQuestMode`, `${QUEST}:UseQuestNPCIndicators`, `${QUEST}:EnableQuestLogTab`, `${QUEST}:CreateQuestNPCMarkers`],
      },
      {
        title: 'Daily & weekly reset',
        help: 'When daily and weekly quests can be done again.',
        fields: [`${QUEST}:DailyResetHour`, `${QUEST}:DailyResetMinute`, `${QUEST}:WeeklyResetDay`, `${QUEST}:WeeklyResetHour`, `${QUEST}:WeeklyResetMinute`, `${QUEST}:UseUTCTime`],
      },
      { title: 'Quest messages', fields: messageFields.map(([name]) => name) },
    ],
    rest: 'File',
    fields: {
      m_Version: { label: 'Version' },
      UseReputation: { label: 'Reputation' },
      ShowHardlineHUD: { label: 'Show in HUD', help: 'A player’s reputation on screen.', when: REPUTATION },
      EntityReputation: {
        label: 'Reputation per kill',
        help: 'By class name, what killing it gives; the closest matching class counts.',
        when: REPUTATION,
      },
      ReputationLossOnDeath: { label: 'Loss on death', help: 'Reputation a player loses on dying. 0: none.', when: REPUTATION },
      MaxReputation: { label: 'Display maximum', help: 'Only for display: HUD and book colour reputation against it. 0: no maximum.', when: REPUTATION },

      UseFactionReputation: { label: 'Faction reputation', help: 'Reputation with each AI faction, given by quests.' },
      EnableFactionPersistence: { label: 'Keep faction', help: 'A player keeps their faction across sessions.' },

      EnableItemRarity: { label: 'Item rarity', help: 'Shows each item’s rarity in the inventory and inspect view.' },
      UseItemRarityOnInventoryIcons: { label: 'Colour inventory icons', when: { path: 'EnableItemRarity', equals: [true], reason: 'Only with item rarity on' } },
      DefaultItemRarity: { label: 'Default rarity', help: 'For items the list doesn’t name.' },
      ItemRarityParentSearch: { label: 'Use parent classes', help: 'An item not in the list takes the rarity of a listed class it derives from.' },
      ItemRarity: { label: 'Rarities', help: 'By class name (lower case), the item’s rarity: 1 Poor to 8 Exotic, 9 Quest, 10 Collectable, 11 Ingredient.' },
      UseItemRarityForMarketPurchase: { label: 'Needed to buy', help: 'Traders sell an item only to players with the reputation its rarity needs.', when: REPUTATION },
      UseItemRarityForMarketSell: { label: 'Needed to sell', help: 'Traders buy an item only from players with the reputation its rarity needs.', when: REPUTATION },
      ...Object.fromEntries(RARITIES.map((rarity) => [`${rarity}ItemRequirement`, { label: rarity, when: REPUTATION }])),

      [`${QUEST}:EnableQuests`]: { label: 'Quests' },
      [`${QUEST}:MaxActiveQuests`]: { label: 'Active quests per player', help: '-1: no limit.', when: QUESTS },
      [`${QUEST}:GroupQuestMode`]: {
        label: 'Group quests',
        options: [
          { value: 0, label: 'Only the group owner accepts and turns in' },
          { value: 1, label: 'Everyone accepts, only the owner turns in' },
          { value: 2, label: 'Everyone accepts and turns in' },
        ],
        when: QUESTS,
      },
      [`${QUEST}:UseQuestNPCIndicators`]: { label: 'Markers over quest givers', help: 'A sign above characters with a quest for the player.', when: QUESTS },
      [`${QUEST}:EnableQuestLogTab`]: { label: 'Quest log tab', help: 'Expansion’s scripts don’t read it in this version.' },
      [`${QUEST}:CreateQuestNPCMarkers`]: { label: 'Map markers for quest givers', help: 'Expansion’s scripts don’t read it in this version.' },

      [`${QUEST}:DailyResetHour`]: { label: 'Daily hour', min: 0, max: 23, when: QUESTS },
      [`${QUEST}:DailyResetMinute`]: { label: 'Daily minute', min: 0, max: 59, when: QUESTS },
      [`${QUEST}:WeeklyResetDay`]: { label: 'Weekly day', options: DAYS.map((day) => ({ value: day, label: day })), when: QUESTS },
      [`${QUEST}:WeeklyResetHour`]: { label: 'Weekly hour', min: 0, max: 23, when: QUESTS },
      [`${QUEST}:WeeklyResetMinute`]: { label: 'Weekly minute', min: 0, max: 59, when: QUESTS },
      [`${QUEST}:UseUTCTime`]: { label: 'Times in UTC', help: 'Off: the server’s local time.', when: QUESTS },
      ...Object.fromEntries(messageFields),
    },
  },
];
