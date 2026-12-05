// Expansion: the chat settings of its settings files.
import { settingsCard } from '../settings.js';

const LOGS = 'profiles/ExpansionMod/Settings/LogsSettings.json';
const CHAT = 'profiles/ExpansionMod/Settings/ChatSettings.json';

export const EXPANSION_CHAT = settingsCard('expansion', 'chat', [
  {
    title: 'Chat',
    fields: [
      { file: LOGS, key: 'Chat', label: 'Write chat to the admin log', kind: 'switch', help: 'Needed for Players → Chat to show the messages of Expansion’s channels.' },
      { file: CHAT, key: 'EnableGlobalChat', label: 'Global channel', kind: 'switch', help: 'A channel every player on the server reads.' },
      { file: CHAT, key: 'EnablePartyChat', label: 'Party channel', kind: 'switch', help: 'A channel for the members of a party (group).' },
      { file: CHAT, key: 'EnableTransportChat', label: 'Vehicle channel', kind: 'switch', help: 'A channel for everyone in the same vehicle.' },
      {
        file: CHAT,
        key: 'EnableExpansionChat',
        label: 'Expansion chat window',
        kind: 'switch',
        help: 'Expansion’s own chat window, which shows its channels, in place of the game’s chat.',
      },
    ],
  },
]);
