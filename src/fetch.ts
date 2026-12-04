/** The part of `fetch` the manager's outgoing requests use (Steam's Web API, hooks), so a test can answer in its place. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;
