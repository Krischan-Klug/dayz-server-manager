// Expansion's settings, Map & party: MapSettings, NameTagsSettings, PartySettings, PlayerListSettings.
import type { ExpansionPage, FieldOverride } from '../declare.js';

const MAP_ON: FieldOverride['when'] = { path: 'EnableMap', equals: [1], reason: 'Only with the map on' };
const SERVER_MARKERS_ON: FieldOverride['when'] = { path: 'EnableServerMarkers', equals: [1], reason: 'Only with server markers on' };
const COMPASS_ON: FieldOverride['when'] = { path: 'EnableHUDCompass', equals: [1], reason: 'Only with the HUD compass on' };

export const MAP_PAGES: ExpansionPage[] = [
  {
    id: 'map',
    title: 'Map & party',
    file: 'MapSettings.json',
    also: [
      { file: 'NameTagsSettings.json', rest: 'Name tags file' },
      { file: 'PartySettings.json', rest: 'Party file' },
      { file: 'PlayerListSettings.json', rest: 'Player list file' },
    ],
    sections: [
      {
        title: 'Map',
        fields: ['EnableMap', 'UseMapOnMapItem', 'CanOpenMapWithKeyBinding', 'NeedMapItemForKeyBinding', 'ShowPlayerPosition', 'ShowMapStats', 'CreateDeathMarker', 'PlayerLocationNotifier'],
      },
      { title: 'Player markers', fields: ['CanCreateMarker', 'CanCreate3DMarker', 'NeedPenItemForCreateMarker', 'NeedGPSItemForCreateMarker', 'ShowDistanceOnPersonalMarkers'] },
      { title: 'Server markers', fields: ['EnableServerMarkers', 'ShowNameOnServerMarkers', 'ShowDistanceOnServerMarkers', 'ServerMarkers'] },
      {
        title: 'GPS & compass',
        fields: ['EnableHUDGPS', 'NeedGPSItemForKeyBinding', 'EnableHUDCompass', 'NeedCompassItemForHUDCompass', 'NeedGPSItemForHUDCompass', 'CompassColor', 'CompassBadgesColor'],
      },
      {
        title: 'Name tags',
        fields: [
          'NameTagsSettings.json:EnablePlayerTags',
          'NameTagsSettings.json:PlayerTagViewRange',
          'NameTagsSettings.json:OnlyInSafeZones',
          'NameTagsSettings.json:OnlyInTerritories',
          'NameTagsSettings.json:PlayerTagsIcon',
          'NameTagsSettings.json:PlayerTagsColor',
          'NameTagsSettings.json:PlayerNameColor',
          'NameTagsSettings.json:ShowPlayerFaction',
          'NameTagsSettings.json:ShowPlayerItemInHands',
          'NameTagsSettings.json:UseRarityColorForItemInHands',
          'NameTagsSettings.json:ShowNPCTags',
        ],
      },
      {
        title: 'Parties',
        fields: [
          'PartySettings.json:EnableParties',
          'PartySettings.json:MaxMembersInParty',
          'PartySettings.json:UseWholeMapForInviteList',
          'PartySettings.json:InviteCooldown',
          'PartySettings.json:DisplayPartyTag',
          'PartySettings.json:ForcePartyToHaveTags',
        ],
      },
      {
        title: 'Party markers',
        fields: [
          'PartySettings.json:ShowPartyMemberMapMarkers',
          'PartySettings.json:ShowPartyMember3DMarkers',
          'PartySettings.json:ShowNameOnPartyMembersMarkers',
          'PartySettings.json:ShowDistanceUnderPartyMembersMarkers',
          'PartySettings.json:CanCreatePartyMarkers',
          'PartySettings.json:EnableQuickMarker',
          'PartySettings.json:ShowNameOnQuickMarkers',
          'PartySettings.json:ShowDistanceUnderQuickMarkers',
        ],
      },
      {
        title: 'Party HUD',
        fields: [
          'PartySettings.json:ShowPartyMemberHUD',
          'PartySettings.json:ShowHUDMemberBlood',
          'PartySettings.json:ShowHUDMemberStates',
          'PartySettings.json:ShowHUDMemberStance',
          'PartySettings.json:ShowHUDMemberDistance',
        ],
      },
      { title: 'Player list', fields: ['PlayerListSettings.json:EnablePlayerList', 'PlayerListSettings.json:EnableTooltip'] },
    ],
    rest: 'File',
    fields: {
      EnableMap: { label: 'Expansion map', help: 'Expansion’s map with markers in place of the game’s.' },
      UseMapOnMapItem: { label: 'Map item opens it', help: 'Using a paper map opens Expansion’s map.', when: MAP_ON },
      CanOpenMapWithKeyBinding: { label: 'Open with a key', when: MAP_ON },
      NeedMapItemForKeyBinding: { label: 'Key needs a map item', help: 'The key only works with a map or GPS in the inventory.' },
      ShowPlayerPosition: {
        label: 'Own position',
        options: [
          { value: 0, label: 'Hidden' },
          { value: 1, label: 'Shown' },
          { value: 2, label: 'Shown with a compass' },
        ],
        help: 'Whether players see where they are on the map.',
      },
      ShowMapStats: { label: 'Marker info tooltip' },
      CreateDeathMarker: { label: 'Death marker', help: 'A marker where the player last died.', when: MAP_ON },
      PlayerLocationNotifier: { label: 'Place names', help: 'Shows the name of a town or place when a player gets there.' },

      CanCreateMarker: { label: 'Players set markers' },
      CanCreate3DMarker: { label: '3D markers', help: 'Markers that also show in the world, not only on the map.' },
      NeedPenItemForCreateMarker: { label: 'Needs a pen' },
      NeedGPSItemForCreateMarker: { label: 'Needs a GPS' },
      ShowDistanceOnPersonalMarkers: { label: 'Show distance' },

      EnableServerMarkers: { label: 'Server markers', help: 'Markers the server sets for everyone, such as traders.' },
      ShowNameOnServerMarkers: { label: 'Show name', when: SERVER_MARKERS_ON },
      ShowDistanceOnServerMarkers: { label: 'Show distance', when: SERVER_MARKERS_ON },
      ServerMarkers: { label: 'Markers', when: SERVER_MARKERS_ON, template: { m_UID: '', m_Visibility: 6, m_Is3D: 1, m_Text: '', m_IconName: 'Trader', m_Color: -1, m_Position: [0, 0, 0], m_Locked: 0, m_Persist: 1 } },
      'ServerMarkers[].m_UID': { label: 'ID', help: 'Unique among the markers.' },
      'ServerMarkers[].m_Text': { label: 'Name' },
      'ServerMarkers[].m_Visibility': {
        label: 'Visible',
        options: [
          { value: 0, label: 'Nowhere' },
          { value: 2, label: 'In the world' },
          { value: 4, label: 'On the map' },
          { value: 6, label: 'Map and world' },
        ],
      },
      'ServerMarkers[].m_Is3D': { label: '3D' },
      'ServerMarkers[].m_IconName': { label: 'Icon', help: 'An Expansion icon name, e.g. Trader.' },
      'ServerMarkers[].m_Color': { label: 'Colour' },
      'ServerMarkers[].m_Position': { label: 'Position', unit: 'm' },
      'ServerMarkers[].m_Locked': { label: 'Locked' },
      'ServerMarkers[].m_Persist': { label: 'Persistent' },

      EnableHUDGPS: { label: 'HUD GPS', help: 'A small map on screen.' },
      NeedGPSItemForKeyBinding: { label: 'HUD GPS needs a GPS', when: { path: 'EnableHUDGPS', equals: [1], reason: 'Only with the HUD GPS on' } },
      EnableHUDCompass: { label: 'HUD compass', help: 'A compass bar at the top of the screen.' },
      NeedCompassItemForHUDCompass: { label: 'Compass works', help: 'A compass in the inventory shows the bar.', when: COMPASS_ON },
      NeedGPSItemForHUDCompass: { label: 'GPS works', help: 'A GPS in the inventory shows the bar. With both off the bar is always there; in a helicopter it shows too.', when: COMPASS_ON },
      CompassColor: { label: 'Compass colour', when: COMPASS_ON },
      CompassBadgesColor: { label: 'Compass marker colour', when: COMPASS_ON },

      'NameTagsSettings.json:EnablePlayerTags': { label: 'Player name tags', help: 'The name of a player you look at.' },
      'NameTagsSettings.json:PlayerTagViewRange': { label: 'Range', unit: 'm', min: 0 },
      'NameTagsSettings.json:OnlyInSafeZones': { label: 'Only in safe zones' },
      'NameTagsSettings.json:OnlyInTerritories': { label: 'Only in territories' },
      'NameTagsSettings.json:PlayerTagsIcon': { label: 'Icon', help: 'An Expansion icon name, e.g. Persona.' },
      'NameTagsSettings.json:PlayerTagsColor': { label: 'Icon colour' },
      'NameTagsSettings.json:PlayerNameColor': { label: 'Name colour' },
      'NameTagsSettings.json:ShowPlayerFaction': { label: 'Show faction' },
      'NameTagsSettings.json:ShowPlayerItemInHands': { label: 'Show item in hands' },
      'NameTagsSettings.json:UseRarityColorForItemInHands': { label: 'Rarity colour for item' },
      'NameTagsSettings.json:ShowNPCTags': { label: 'NPC name tags', help: 'Also for traders and AI.' },

      'PartySettings.json:EnableParties': { label: 'Parties', help: 'Groups of players who see each other on the map and share a chat channel.' },
      'PartySettings.json:MaxMembersInParty': { label: 'Members at most', min: 0, help: '0: no limit.' },
      'PartySettings.json:UseWholeMapForInviteList': { label: 'Invite anyone online', help: 'Off: only players nearby.' },
      'PartySettings.json:InviteCooldown': { label: 'Invite cooldown', help: 'Expansion’s current scripts don’t read this.' },
      'PartySettings.json:DisplayPartyTag': { label: 'Show party tag', help: 'The party’s tag next to names in chat and the kill feed.' },
      'PartySettings.json:ForcePartyToHaveTags': { label: 'Tags for old parties', help: 'Parties from before tags existed get one from the start of their name.' },

      'PartySettings.json:ShowPartyMemberMapMarkers': { label: 'Members on the map' },
      'PartySettings.json:ShowPartyMember3DMarkers': { label: 'Members in the world' },
      'PartySettings.json:ShowNameOnPartyMembersMarkers': { label: 'Member names' },
      'PartySettings.json:ShowDistanceUnderPartyMembersMarkers': { label: 'Member distance' },
      'PartySettings.json:CanCreatePartyMarkers': { label: 'Party markers', help: 'Markers every member sees.' },
      'PartySettings.json:EnableQuickMarker': { label: 'Quick markers', help: 'A key that marks the spot a player looks at for the party.' },
      'PartySettings.json:ShowNameOnQuickMarkers': { label: 'Quick marker names' },
      'PartySettings.json:ShowDistanceUnderQuickMarkers': { label: 'Quick marker distance' },

      'PartySettings.json:ShowPartyMemberHUD': { label: 'Member list on screen' },
      'PartySettings.json:ShowHUDMemberBlood': { label: 'Blood' },
      'PartySettings.json:ShowHUDMemberStates': { label: 'Status' },
      'PartySettings.json:ShowHUDMemberStance': { label: 'Stance' },
      'PartySettings.json:ShowHUDMemberDistance': { label: 'Distance' },

      'PlayerListSettings.json:EnablePlayerList': { label: 'Player list', help: 'A list of the players online.' },
      'PlayerListSettings.json:EnableTooltip': { label: 'Tooltips' },
    },
  },
];
