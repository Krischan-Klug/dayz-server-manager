import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Status } from '../../src/shared/types';
import { api, ApiError } from './api';
import { playersOnline, StatusStore } from './status';

/** Lets every pending promise chain run. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

vi.mock('./api', async (original) => ({ ...(await original<typeof import('./api')>()), api: { status: vi.fn() } }));

const status = vi.mocked(api.status);

/** Answers to status requests, each sent when the test says so. */
function answers() {
  const pending: ((value: Status) => void)[] = [];
  status.mockImplementation(() => new Promise<Status>((resolve) => pending.push(resolve)));
  return {
    get open() {
      return pending.length;
    },
    answer: (value: Partial<Status>) => pending.shift()!(value as Status),
  };
}

beforeEach(() => {
  status.mockReset();
});

describe('StatusStore.poll', () => {
  it('sends one request and resolves once its answer is in', async () => {
    const requests = answers();
    const store = new StatusStore();
    let done = false;
    void store.poll().then(() => (done = true));
    await settle();
    expect(requests.open).toBe(1);
    expect(done).toBe(false);

    requests.answer({ name: 'A' });
    await settle();
    expect(done).toBe(true);
    expect(store.get().status?.name).toBe('A');
  });

  it('queues one more request behind the one on its way, for all callers together', async () => {
    const requests = answers();
    const store = new StatusStore();
    void store.poll();
    await settle();
    const second = store.poll();
    const third = store.poll();
    expect(second).toBe(third);
    expect(status).toHaveBeenCalledTimes(1);

    requests.answer({ name: 'old' });
    await settle();
    // The follow-up starts only after the first answer, so it sees changes made meanwhile.
    expect(status).toHaveBeenCalledTimes(2);
    requests.answer({ name: 'new' });
    await second;
    expect(store.get().status?.name).toBe('new');
  });

  it('keeps the identity of an unchanged status, so nothing re-renders for it', async () => {
    const requests = answers();
    const store = new StatusStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const first = store.poll();
    await settle();
    requests.answer({ name: 'A' });
    await first;
    const snapshot = store.get();

    const again = store.poll();
    await settle();
    requests.answer({ name: 'A' });
    await again;
    expect(store.get()).toBe(snapshot);
    expect(listener).toHaveBeenCalledOnce();
  });

  it('marks the manager unreachable on a failure, but not on a lost session', async () => {
    const store = new StatusStore();
    status.mockRejectedValueOnce(new ApiError(401, 'Not signed in'));
    await store.poll();
    expect(store.get().reachable).toBe(true);

    status.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await store.poll();
    expect(store.get().reachable).toBe(false);
  });
});

describe('playersOnline', () => {
  it('names the players, the first five and a count of the rest', () => {
    expect(playersOnline([])).toBeUndefined();
    expect(playersOnline(['Anna'])).toBe('1 player online: Anna.');
    expect(playersOnline(['A', 'B', 'C', 'D', 'E', 'F', 'G'])).toBe('7 players online: A, B, C, D, E and 2 more.');
  });
});
