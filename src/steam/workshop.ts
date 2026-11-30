import { HttpError } from '../errors.js';
import type { WorkshopItem, WorkshopRef, WorkshopSearch } from '../shared/types.js';

const DAYZ_APP_ID = 221100;
const API = 'https://api.steampowered.com';
const DETAILS_URL = `${API}/ISteamRemoteStorage/GetPublishedFileDetails/v1/`;
const COLLECTION_URL = `${API}/ISteamRemoteStorage/GetCollectionDetails/v1/`;
const QUERY_URL = `${API}/IPublishedFileService/QueryFiles/v1/`;
const GET_DETAILS_URL = `${API}/IPublishedFileService/GetDetails/v1/`;
const PAGE_SIZE = 20;
// EPublishedFileQueryType
const RANKED_BY_TEXT_SEARCH = 11;
const RANKED_BY_SUBSCRIPTIONS = 12;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** What Steam reports about one Workshop item. */
export interface WorkshopDetails {
  id: string;
  title: string;
  appId: number | undefined;
  /** Unix seconds */
  timeUpdated: number;
}

interface PublishedFile {
  publishedfileid?: string;
  result?: number;
  title?: string;
  consumer_app_id?: number;
  consumer_appid?: number;
  time_updated?: number;
  preview_url?: string;
  file_size?: string | number;
  subscriptions?: number;
  children?: { publishedfileid?: string }[];
}

interface Body {
  response?: {
    total?: number;
    publishedfiledetails?: PublishedFile[];
    collectiondetails?: PublishedFile[];
  };
}

/** The Workshop id in a Workshop link or a bare id, null when there is none. */
export function parseWorkshopId(input: string): string | null {
  const text = input.trim();
  if (/^\d+$/.test(text)) return text;
  return /[?&]id=(\d+)/.exec(text)?.[1] ?? null;
}

/** A mod folder name derived from the Workshop title, the id when nothing usable remains. */
export function folderName(title: string, id: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || id
  );
}

const form = (values: Record<string, string>) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(values).toString(),
});

const indexed = (name: string, ids: string[]) => Object.fromEntries(ids.map((id, index) => [`${name}[${index}]`, id]));

/**
 * DayZ Workshop through Steam's Web API. Item details and collections are public; search and
 * required items need a Steam Web API key.
 */
export class Workshop {
  constructor(
    /** The Steam Web API key, asked for at every use; empty when there is none */
    private readonly apiKey: () => string,
    private readonly fetchFn: Fetch = (url, init) => fetch(url, init),
  ) {}

  get configured(): boolean {
    return this.apiKey() !== '';
  }

  /** Checks a Steam Web API key with one search request; throws when Steam rejects it. */
  async checkKey(key: string): Promise<void> {
    await this.query(key, '', 1, 1);
  }

  /** Title and update time of many items in one request. Unknown items are left out. */
  async details(ids: string[]): Promise<Map<string, WorkshopDetails>> {
    const found = new Map<string, WorkshopDetails>();
    if (ids.length === 0) return found;
    const body = await this.request(DETAILS_URL, form({ itemcount: String(ids.length), ...indexed('publishedfileids', ids) }));
    for (const file of body.response?.publishedfiledetails ?? []) {
      if (file.result !== 1 || !file.publishedfileid) continue;
      const id = file.publishedfileid;
      found.set(id, { id, title: file.title?.trim() || id, appId: file.consumer_app_id, timeUpdated: file.time_updated ?? 0 });
    }
    return found;
  }

  /**
   * The DayZ mods behind a Workshop link or id: the item itself, or every DayZ mod of a
   * collection in collection order. Each comes with the items it requires, when a key is set.
   */
  async resolve(input: string): Promise<WorkshopItem[]> {
    const id = parseWorkshopId(input);
    if (!id) throw new HttpError(400, 'Not a Steam Workshop link or ID');

    const members = await this.collection(id);
    const ids = members ?? [id];
    const details = await this.details(ids);
    const mods = ids.flatMap((itemId) => {
      const item = details.get(itemId);
      return item?.appId === DAYZ_APP_ID ? [item] : [];
    });
    if (mods.length === 0) {
      if (members) throw new HttpError(422, `Workshop collection ${id} contains no DayZ mods`);
      if (!details.has(id)) throw new HttpError(404, `Workshop item ${id} was not found`);
      throw new HttpError(422, `Workshop item ${id} is not a DayZ mod`);
    }
    return Promise.all(
      mods.map(async (mod) => ({ id: mod.id, title: mod.title, name: folderName(mod.title, mod.id), requires: await this.requiredItems(mod.id) })),
    );
  }

  /** A text search among DayZ Workshop items, 20 per page; the most subscribed without text. */
  async search(text: string, page: number): Promise<WorkshopSearch> {
    const key = this.apiKey();
    if (!key) return { configured: false, total: 0, items: [] };
    const body = await this.query(key, text, page, PAGE_SIZE);
    const items = (body.response?.publishedfiledetails ?? [])
      .filter((file) => file.result === 1 && file.publishedfileid)
      .map((file) => ({
        id: file.publishedfileid!,
        title: file.title?.trim() || file.publishedfileid!,
        previewUrl: file.preview_url || null,
        fileSize: Number(file.file_size ?? 0),
        updatedAt: new Date((file.time_updated ?? 0) * 1000).toISOString(),
        subscriptions: file.subscriptions ?? 0,
      }));
    return { configured: true, total: body.response?.total ?? items.length, items };
  }

  /** Ids of the Workshop items an item requires. Needs the API key. */
  async requires(id: string): Promise<string[]> {
    const key = this.apiKey();
    if (!key) throw new HttpError(409, 'No Steam Web API key is set');
    const params = new URLSearchParams({ key, 'publishedfileids[0]': id, includechildren: 'true' });
    const body = await this.request(`${GET_DETAILS_URL}?${params}`, { method: 'GET' });
    const children = body.response?.publishedfiledetails?.[0]?.children ?? [];
    return children.flatMap((child) => (child.publishedfileid ? [child.publishedfileid] : []));
  }

  /** Required items with their titles, empty without a key. */
  private async requiredItems(id: string): Promise<WorkshopRef[]> {
    if (!this.configured) return [];
    const ids = await this.requires(id);
    const details = await this.details(ids);
    return ids.map((requiredId) => ({ id: requiredId, title: details.get(requiredId)?.title ?? requiredId }));
  }

  /** The item ids of a collection in collection order, null when the id is no collection. */
  private async collection(id: string): Promise<string[] | null> {
    const body = await this.request(COLLECTION_URL, form({ collectioncount: '1', 'publishedfileids[0]': id }));
    const collection = body.response?.collectiondetails?.[0];
    if (collection?.result !== 1 || !collection.children) return null;
    return collection.children.flatMap((child) => (child.publishedfileid ? [child.publishedfileid] : []));
  }

  /** A page of DayZ Workshop items: matching `text`, or the most subscribed without text. */
  private query(key: string, text: string, page: number, perPage: number): Promise<Body> {
    const params = new URLSearchParams({
      key,
      appid: String(DAYZ_APP_ID),
      query_type: String(text ? RANKED_BY_TEXT_SEARCH : RANKED_BY_SUBSCRIPTIONS),
      page: String(page),
      numperpage: String(perPage),
      search_text: text,
    });
    return this.request(`${QUERY_URL}?${params}`, { method: 'GET' });
  }

  private async request(url: string, init: RequestInit): Promise<Body> {
    const response = await this.fetchFn(url, init).catch(() => null);
    if (!response) throw new HttpError(502, 'Could not reach the Steam Workshop');
    if (response.status === 401 || response.status === 403) {
      throw new HttpError(422, 'Steam rejected the Steam Web API key. Check that it was copied completely.');
    }
    const body = response.ok ? ((await response.json().catch(() => null)) as Body | null) : null;
    if (!body) throw new HttpError(502, `The Steam Workshop answered with an error (HTTP ${response.status})`);
    return body;
  }
}
