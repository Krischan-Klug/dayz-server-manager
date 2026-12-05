// Expansion's settings, Chat & notifications: ChatSettings (with LogsSettings' Chat), NotificationSettings,
// NotificationSchedulerSettings.
import type { ExpansionPage, FieldOverride } from '../declare.js';

/** The chat colours, as the catalogue names them */
const COLORS: Record<string, { label: string; help?: string }> = {
  GlobalChatColor: { label: 'Global channel' },
  PartyChatColor: { label: 'Party channel' },
  TransportChatColor: { label: 'Vehicle channel' },
  DirectChatColor: { label: 'Direct chat', help: 'Players nearby.' },
  TransmitterChatColor: { label: 'Radio' },
  AdminChatColor: { label: 'Admin and BattlEye' },
  SystemChatColor: { label: 'System' },
  StatusMessageColor: { label: 'Status messages' },
  ActionMessageColor: { label: 'Action messages' },
  FriendlyMessageColor: { label: 'Friendly messages' },
  ImportantMessageColor: { label: 'Important messages' },
  DefaultMessageColor: { label: 'Other messages' },
};

/** The kill feed's causes of death, as the catalogue names them */
const KILL_FEED: Record<string, { label: string; help?: string }> = {
  KillFeedWeapon: { label: 'Shot' },
  KillFeedMeleeWeapon: { label: 'Melee weapon' },
  KillFeedBarehands: { label: 'Fists' },
  KillFeedWeaponExplosion: { label: 'Explosion' },
  KillFeedInfected: { label: 'Infected' },
  KillFeedAnimal: { label: 'Animal' },
  KillFeedFall: { label: 'Fall' },
  KillFeedDrowned: { label: 'Drowning' },
  KillFeedBarbedWire: { label: 'Barbed wire' },
  KillFeedFire: { label: 'Fire' },
  KillFeedBleeding: { label: 'Bleeding' },
  KillFeedDehydration: { label: 'Thirst' },
  KillFeedStarvation: { label: 'Hunger' },
  KillFeedStatusEffects: { label: 'Illness', help: 'Diseases, poisoning and similar.' },
  KillFeedSuicide: { label: 'Suicide' },
  KillFeedCarHitDriver: { label: 'Run over by a car' },
  KillFeedCarHitNoDriver: { label: 'Hit by a driverless car' },
  KillFeedCarCrash: { label: 'Car crash, driver' },
  KillFeedCarCrashCrew: { label: 'Car crash, passengers' },
  KillFeedHeliHitDriver: { label: 'Hit by a helicopter' },
  KillFeedHeliHitNoDriver: { label: 'Hit by a pilotless helicopter' },
  KillFeedHeliCrash: { label: 'Helicopter crash, pilot' },
  KillFeedHeliCrashCrew: { label: 'Helicopter crash, passengers' },
  KillFeedBoatHitDriver: { label: 'Run over by a boat' },
  KillFeedBoatHitNoDriver: { label: 'Hit by a driverless boat' },
  KillFeedBoatCrash: { label: 'Boat crash, driver' },
  KillFeedBoatCrashCrew: { label: 'Boat crash, passengers' },
  KillFeedKilledUnknown: { label: 'Unknown killer' },
  KillFeedDiedUnknown: { label: 'Unknown cause' },
};

const KILL_FEED_ON: FieldOverride['when'] = { path: 'NotificationSettings.json:EnableKillFeed', equals: [1], reason: 'Only with the kill feed on' };
const SCHEDULER_ON: FieldOverride['when'] = { path: 'NotificationSchedulerSettings.json:Enabled', equals: [1], reason: 'Only with scheduled messages on' };

/** How a message reaches the players (`ExpansionAnnouncementType`; nothing shows a muted one) */
const MESSAGE_TYPES = [
  { value: 0, label: 'Chat message' },
  { value: 1, label: 'Notification' },
  { value: 2, label: 'Not shown' },
];

export const CHAT_PAGES: ExpansionPage[] = [
  {
    id: 'chat',
    title: 'Chat & notifications',
    file: 'ChatSettings.json',
    also: [
      { file: 'NotificationSettings.json', rest: 'Notifications file' },
      { file: 'NotificationSchedulerSettings.json', rest: 'Scheduler file' },
    ],
    sections: [
      {
        title: 'Channels',
        fields: ['EnableGlobalChat', 'EnablePartyChat', 'EnableTransportChat', 'EnableExpansionChat', 'LogsSettings.json:Chat', 'BlacklistedWords'],
      },
      { title: 'Colours', fields: ['ChatColors'] },
      {
        title: 'Notifications',
        fields: [
          'NotificationSettings.json:EnableNotification',
          'NotificationSettings.json:ShowPlayerJoinServer',
          'NotificationSettings.json:JoinMessageType',
          'NotificationSettings.json:ShowPlayerLeftServer',
          'NotificationSettings.json:LeftMessageType',
          'NotificationSettings.json:ShowTerritoryNotifications',
        ],
      },
      {
        title: 'Airdrop messages',
        fields: [
          'NotificationSettings.json:ShowAirdropStarted',
          'NotificationSettings.json:ShowAirdropClosingOn',
          'NotificationSettings.json:ShowAirdropDropped',
          'NotificationSettings.json:ShowAirdropEnded',
          'NotificationSettings.json:ShowPlayerAirdropStarted',
          'NotificationSettings.json:ShowPlayerAirdropClosingOn',
          'NotificationSettings.json:ShowPlayerAirdropDropped',
        ],
      },
      {
        title: 'Kill feed',
        fields: ['NotificationSettings.json:EnableKillFeed', 'NotificationSettings.json:KillFeedMessageType', 'NotificationSettings.json:KillFeedAI', 'NotificationSettings.json:EnableKillFeedDiscordMsg'],
      },
      { title: 'Kill feed causes', fields: Object.keys(KILL_FEED).map((name) => `NotificationSettings.json:${name}`) },
      {
        title: 'Scheduled messages',
        fields: [
          'NotificationSchedulerSettings.json:Enabled',
          'NotificationSchedulerSettings.json:UseMissionTime',
          'NotificationSchedulerSettings.json:UTC',
          'NotificationSchedulerSettings.json:Notifications',
        ],
      },
    ],
    rest: 'File',
    fields: {
      m_Version: { label: 'Version' },
      EnableGlobalChat: { label: 'Global channel', help: 'A channel every player on the server reads.' },
      EnablePartyChat: { label: 'Party channel', help: 'A channel for the members of a party (group).' },
      EnableTransportChat: { label: 'Vehicle channel', help: 'A channel for everyone in the same vehicle.' },
      EnableExpansionChat: { label: 'Expansion chat window', help: 'Expansion’s own chat window, which shows its channels, in place of the game’s chat.' },
      'LogsSettings.json:Chat': {
        label: 'Write chat to the admin log',
        help: 'Writes every message of Expansion’s channels to the server’s admin log, where Players → Chat reads them, and to Expansion’s own log.',
      },
      BlacklistedWords: { label: 'Blocked words', help: 'Replaced by *** in chat messages.' },
      ChatColors: { label: 'Chat colours' },
      ...Object.fromEntries(Object.entries(COLORS).map(([name, override]) => [`ChatColors.${name}`, override])),

      'NotificationSettings.json:EnableNotification': { label: 'Notifications', help: 'Expansion’s pop-up messages. Off: none show; messages set to chat still appear.' },
      'NotificationSettings.json:ShowPlayerJoinServer': { label: 'Player joined' },
      'NotificationSettings.json:JoinMessageType': {
        label: 'Joined as',
        options: MESSAGE_TYPES,
        when: { path: 'NotificationSettings.json:ShowPlayerJoinServer', equals: [1], reason: 'Only with “Player joined” on' },
      },
      'NotificationSettings.json:ShowPlayerLeftServer': { label: 'Player left' },
      'NotificationSettings.json:LeftMessageType': {
        label: 'Left as',
        options: MESSAGE_TYPES,
        when: { path: 'NotificationSettings.json:ShowPlayerLeftServer', equals: [1], reason: 'Only with “Player left” on' },
      },
      'NotificationSettings.json:ShowTerritoryNotifications': { label: 'Territory messages', help: 'Entering and leaving territories.' },

      'NotificationSettings.json:ShowAirdropStarted': { label: 'Plane on its way' },
      'NotificationSettings.json:ShowAirdropClosingOn': { label: 'Plane close' },
      'NotificationSettings.json:ShowAirdropDropped': { label: 'Dropped' },
      'NotificationSettings.json:ShowAirdropEnded': { label: 'Ended' },
      'NotificationSettings.json:ShowPlayerAirdropStarted': { label: 'Called drop on its way', help: 'For an airdrop a player called in.' },
      'NotificationSettings.json:ShowPlayerAirdropClosingOn': { label: 'Called drop close', help: 'For an airdrop a player called in.' },
      'NotificationSettings.json:ShowPlayerAirdropDropped': { label: 'Called drop dropped', help: 'For an airdrop a player called in.' },

      'NotificationSettings.json:EnableKillFeed': { label: 'Kill feed', help: 'A message to everyone when a player dies.' },
      'NotificationSettings.json:KillFeedMessageType': { label: 'Shown as', options: MESSAGE_TYPES, when: KILL_FEED_ON },
      'NotificationSettings.json:KillFeedAI': { label: 'AI deaths', help: 'Also when AI dies. Players killed by AI are reported either way.', when: KILL_FEED_ON },
      'NotificationSettings.json:EnableKillFeedDiscordMsg': { label: 'To Discord', help: 'Through the Discord webhook of Community Online Tools.', when: KILL_FEED_ON },
      ...Object.fromEntries(Object.entries(KILL_FEED).map(([name, override]) => [`NotificationSettings.json:${name}`, { ...override, when: KILL_FEED_ON }])),

      'NotificationSchedulerSettings.json:Enabled': { label: 'Scheduled messages', help: 'Notifications at set times.' },
      'NotificationSchedulerSettings.json:UseMissionTime': {
        label: 'Count from server start',
        help: 'Times count from the start of the server (0:00:00 is the start), not the clock.',
        when: SCHEDULER_ON,
      },
      'NotificationSchedulerSettings.json:UTC': {
        label: 'UTC',
        help: 'Off: the server’s time zone.',
        when: { path: 'NotificationSchedulerSettings.json:UseMissionTime', equals: [0], reason: 'Only with clock times' },
      },
      'NotificationSchedulerSettings.json:Notifications': {
        label: 'Messages',
        when: SCHEDULER_ON,
        template: { Hour: 12, Minute: 0, Second: 0, Title: '', Text: '', Icon: 'Info', Color: '' },
      },
      'NotificationSchedulerSettings.json:Notifications[].Hour': { label: 'Hour', min: 0, max: 23 },
      'NotificationSchedulerSettings.json:Notifications[].Minute': { label: 'Minute', min: 0, max: 59 },
      'NotificationSchedulerSettings.json:Notifications[].Second': { label: 'Second', min: 0, max: 59 },
      'NotificationSchedulerSettings.json:Notifications[].Title': { label: 'Title' },
      'NotificationSchedulerSettings.json:Notifications[].Text': { label: 'Text' },
      'NotificationSchedulerSettings.json:Notifications[].Icon': { label: 'Icon', help: 'An Expansion icon name, e.g. Info, or an image path.' },
      'NotificationSchedulerSettings.json:Notifications[].Color': { label: 'Colour' },
    },
  },
];
