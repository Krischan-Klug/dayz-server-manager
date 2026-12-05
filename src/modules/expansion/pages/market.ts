// Expansion's settings, Market & P2P: MarketSettings, P2PMarketSettings. What each does is read from
// Expansion's market and P2P market scripts.
import type { ExpansionPage, FieldOverride } from '../declare.js';

const P2P = 'P2PMarketSettings.json';

/** The market menu's colours, as the catalogue names them */
const COLORS: Record<string, { label: string; help?: string }> = {
  BaseColorVignette: { label: 'Screen shade', help: 'Darkens the game behind the menu.' },
  BaseColorHeaders: { label: 'Headers' },
  BaseColorLabels: { label: 'Labels' },
  BaseColorText: { label: 'Text' },
  BaseColorCheckboxes: { label: 'Checkboxes' },
  BaseColorInfoSectionBackground: { label: 'Info panel background' },
  BaseColorTooltipsHeaders: { label: 'Tooltip headers' },
  BaseColorTooltipsBackground: { label: 'Tooltip background' },
  ColorDecreaseQuantityButton: { label: 'Less button' },
  ColorDecreaseQuantityIcon: { label: 'Less icon' },
  ColorSetQuantityButton: { label: 'Set amount button' },
  ColorIncreaseQuantityButton: { label: 'More button' },
  ColorIncreaseQuantityIcon: { label: 'More icon' },
  ColorSellPanel: { label: 'Sell panel' },
  ColorSellButton: { label: 'Sell button' },
  ColorBuyPanel: { label: 'Buy panel' },
  ColorBuyButton: { label: 'Buy button' },
  ColorMarketIcon: { label: 'Market icon' },
  ColorFilterOptionsButton: { label: 'Filter button' },
  ColorFilterOptionsIcon: { label: 'Filter icon' },
  ColorSearchFilterButton: { label: 'Search button' },
  ColorCategoryButton: { label: 'Category button' },
  ColorCategoryCollapseIcon: { label: 'Category collapse icon' },
  ColorCurrencyDenominationText: { label: 'Currency text' },
  ColorItemButton: { label: 'Item button' },
  ColorItemInfoIcon: { label: 'Item info icon' },
  ColorItemInfoTitle: { label: 'Item info title' },
  ColorItemInfoHasContainerItems: { label: 'Item has cargo' },
  ColorItemInfoHasAttachments: { label: 'Item has attachments' },
  ColorItemInfoHasBullets: { label: 'Item has ammo' },
  ColorItemInfoIsAttachment: { label: 'Item is attachment' },
  ColorItemInfoIsEquipped: { label: 'Item is equipped' },
  ColorItemInfoAttachments: { label: 'Item attachments' },
  ColorToggleCategoriesText: { label: 'Toggle categories text' },
  ColorCategoryCorners: { label: 'Category corners' },
  ColorCategoryBackground: { label: 'Category background' },
  ColorPlayerStock: { label: 'Player stock' },
  ColorRequirementsNotMet: { label: 'Requirements not met' },
};

/** A spawn position table: rows of position and orientation */
const spawns = (name: string, label: string, help: string): Record<string, FieldOverride> => ({
  [name]: { label, help, template: { Position: [0, 0, 0], Orientation: [0, 0, 0] } },
  [`${name}[].Position`]: { label: 'Position', help: 'x, height, z' },
  [`${name}[].Orientation`]: { label: 'Orientation', help: 'Yaw, pitch, roll in degrees.' },
});

const ATM = { path: 'ATMSystemEnabled', equals: [true], reason: 'Only with ATMs on' };
const P2P_ON = { path: `${P2P}:Enabled`, equals: [true], reason: 'Only with the P2P market on' };

export const MARKET_PAGES: ExpansionPage[] = [
  {
    id: 'market',
    title: 'Market & P2P',
    file: 'MarketSettings.json',
    also: [{ file: P2P, rest: 'P2P file' }],
    sections: [
      {
        title: 'Trading',
        fields: ['MarketSystemEnabled', 'SellPricePercent', 'DisallowUnpersisted', 'DisableClientSellTransactionDetails', 'NetworkBatchSize'],
      },
      {
        title: 'ATMs & bank',
        fields: ['ATMSystemEnabled', 'DefaultDepositMoney', 'MaxDepositMoney', 'Currencies', 'ATMPlayerTransferEnabled', 'UseWholeMapForATMPlayerList', 'ATMPartyLockerEnabled', 'MaxPartyDepositMoney'],
      },
      {
        title: 'Bought vehicles',
        help: 'Where a trader puts a vehicle someone buys: the closest free position within reach of the trader.',
        fields: ['LandSpawnPositions', 'AirSpawnPositions', 'WaterSpawnPositions', 'TrainSpawnPositions', 'MaxVehicleDistanceToTrader', 'LargeVehicles', 'MaxLargeVehicleDistanceToTrader', 'VehicleKeys'],
      },
      {
        title: 'Parking in safe zones',
        help: 'A vehicle parked in a safe zone longer than allowed gets locked until someone pays a fine.',
        fields: ['MaxSZVehicleParkingTime', 'SZVehicleParkingTicketFine', 'SZVehicleParkingFineUseKey'],
      },
      { title: 'Menu', fields: ['CurrencyIcon', 'NetworkCategories'] },
      { title: 'Menu colours', fields: ['MarketMenuColors'] },
      {
        title: 'P2P market',
        help: 'Players list items at a P2P trader for others to buy.',
        fields: [
          `${P2P}:Enabled`,
          `${P2P}:ListingPricePercent`,
          `${P2P}:ListingOwnerDiscountPercent`,
          `${P2P}:MaxListings`,
          `${P2P}:MaxListingTime`,
          `${P2P}:SalesDepositTime`,
          `${P2P}:DisallowUnpersisted`,
          `${P2P}:ExcludedClassNames`,
        ],
      },
      { title: 'P2P menu', fields: [`${P2P}:MenuCategories`] },
    ],
    rest: 'File',
    fields: {
      m_Version: { label: 'Version' },
      MarketSystemEnabled: { label: 'Traders', help: 'Off: traders don’t open their menu and aren’t placed.' },
      SellPricePercent: {
        label: 'Sell price',
        unit: '%',
        min: 0,
        max: 100,
        help: 'Share of the buy price a trader pays, unless the trader zone or the item sets its own.',
      },
      DisallowUnpersisted: { label: 'Refuse unsaved items', help: 'Items the server hasn’t saved yet (just spawned, possible dupes) can’t be sold or paid with.' },
      DisableClientSellTransactionDetails: { label: 'No sale details to players', help: 'Off: each sale sends its price breakdown to the player’s game, for checking sales in the logs.' },
      NetworkBatchSize: { label: 'Items per batch', help: 'How many items of a trader the server sends at once when a menu opens. 0: all at once.' },

      ATMSystemEnabled: { label: 'ATMs' },
      DefaultDepositMoney: { label: 'Starting balance', help: 'Money on the account of a player who joins for the first time.' },
      MaxDepositMoney: { label: 'Account limit', help: 'Most money a player can keep at the ATM.' },
      Currencies: { label: 'Withdrawal currencies', help: 'Money item class names an ATM pays out in. Traders set their own.', when: ATM },
      ATMPlayerTransferEnabled: { label: 'Transfers to players', when: ATM },
      UseWholeMapForATMPlayerList: { label: 'Transfer to anyone online', help: 'Off: only to players nearby.', when: ATM },
      ATMPartyLockerEnabled: { label: 'Party account', help: 'A shared account for the members of a party.', when: ATM },
      MaxPartyDepositMoney: { label: 'Party account limit' },

      ...spawns('LandSpawnPositions', 'Land', 'Cars, trucks and bikes.'),
      ...spawns('AirSpawnPositions', 'Air', 'Helicopters and planes.'),
      ...spawns('WaterSpawnPositions', 'Water', 'Boats.'),
      ...spawns('TrainSpawnPositions', 'Rail', 'Trains, only with the HypeTrain mod.'),
      MaxVehicleDistanceToTrader: { label: 'Reach', unit: 'm', help: 'Positions further from the trader don’t count. A vehicle being sold must be this close to the player too.' },
      LargeVehicles: { label: 'Large vehicles', help: 'Vehicle class names that use the large reach.' },
      MaxLargeVehicleDistanceToTrader: { label: 'Large vehicle reach', unit: 'm' },
      VehicleKeys: { label: 'Keys', help: 'Key class names; a bought vehicle comes with one of them.' },

      MaxSZVehicleParkingTime: { label: 'Free parking', unit: 's', help: 'How long a vehicle may stand still in a safe zone.' },
      SZVehicleParkingTicketFine: { label: 'Fine', help: 'Base fine, plus 1 % for each slot of cargo inside. 0: no fines.' },
      SZVehicleParkingFineUseKey: { label: 'Paying needs the key', help: 'Only someone with the vehicle’s key can pay the fine.' },

      CurrencyIcon: { label: 'Currency icon', help: 'Image path of the icon shown next to prices.' },
      NetworkCategories: {
        label: 'Categories',
        readOnly: true,
        help: 'Expansion fills this from the market category files at each start and saves it empty.',
      },
      'NetworkCategories[].DisplayName': { label: 'Name' },
      'NetworkCategories[].Icon': { label: 'Icon' },
      'NetworkCategories[].Color': { label: 'Colour' },
      'NetworkCategories[].CategoryID': { label: 'ID' },
      'NetworkCategories[].IsExchange': { label: 'Exchange' },
      MarketMenuColors: { label: 'Colours', help: 'Colours of the trader menu.' },
      ...Object.fromEntries(Object.entries(COLORS).map(([name, override]) => [`MarketMenuColors.${name}`, override])),

      [`${P2P}:Enabled`]: { label: 'P2P market' },
      [`${P2P}:ListingPricePercent`]: { label: 'Listing fee', unit: '%', min: 0, max: 100, help: 'Share of the asked price the seller pays to list an item.', when: P2P_ON },
      [`${P2P}:ListingOwnerDiscountPercent`]: {
        label: 'Take-back discount',
        unit: '%',
        min: 0,
        max: 100,
        help: 'A seller who takes their own item back pays the price less this share.',
        when: P2P_ON,
      },
      [`${P2P}:MaxListings`]: { label: 'Listings per player', help: '-1: no limit.', when: P2P_ON },
      [`${P2P}:MaxListingTime`]: { label: 'Listing time', unit: 's', help: 'After this an unsold item leaves the market.', when: P2P_ON },
      [`${P2P}:SalesDepositTime`]: { label: 'Payout kept', unit: 's', help: 'How long the money of a sale waits for the seller to collect it.', when: P2P_ON },
      [`${P2P}:DisallowUnpersisted`]: { label: 'Refuse unsaved items', help: 'Items the server hasn’t saved yet (just spawned, possible dupes) can’t be listed.', when: P2P_ON },
      [`${P2P}:ExcludedClassNames`]: { label: 'Not listable', help: 'Class names that can’t be listed; subclasses count too.', when: P2P_ON },
      [`${P2P}:MenuCategories`]: { label: 'Categories', help: 'The menu’s categories: which class names each includes and excludes, with sub-categories.', when: P2P_ON },
    },
  },
];
