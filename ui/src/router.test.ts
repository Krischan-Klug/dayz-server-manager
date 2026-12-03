import { describe, expect, it, vi } from 'vitest';
import { createRouter, type RouterHistory } from './router';

/** Lets every pending promise chain and queued `hashchange` run. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

/** A browser's history of hash entries; `hashchange` arrives later, as in a browser. */
class FakeBrowser implements RouterHistory {
  entries: { hash: string; state: unknown }[];
  at = 0;
  onHashChange = () => {};

  constructor(hash: string) {
    this.entries = [{ hash, state: null }];
  }

  get state() {
    return this.entries[this.at]!.state;
  }

  get hash() {
    return this.entries[this.at]!.hash;
  }

  replaceState(state: unknown, _unused: string, url?: string) {
    this.entries[this.at] = { hash: url ?? this.hash, state };
  }

  go(delta: number) {
    const before = this.hash;
    this.at += delta;
    if (this.hash !== before) queueMicrotask(this.onHashChange);
  }

  /** A click on a link: a new entry after the current one, the forward ones dropped. */
  link(hash: string) {
    this.entries.splice(this.at + 1, Infinity, { hash, state: null });
    this.at++;
    queueMicrotask(this.onHashChange);
  }
}

function setup({ unsaved = false } = {}) {
  const browser = new FakeBrowser('#/overview');
  const changes = { unsaved };
  let answer: (leave: boolean) => void = () => {};
  const confirm = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
  const router = createRouter({ history: browser, location: browser, confirmLeave: () => confirm, hasUnsaved: () => changes.unsaved });
  browser.onHashChange = router.onHashChange;
  return { browser, router, confirm, changes, answer: (leave: boolean) => answer(leave) };
}

describe('router', () => {
  it('follows links and marks each entry with its index', async () => {
    const { browser, router, confirm } = setup();
    browser.link('#/mods');
    await settle();
    expect(router.current()).toBe('#/mods');
    expect(browser.entries.map((entry) => entry.state)).toEqual([{ index: 0 }, { index: 1 }]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('keeps the page and steps the browser back when leaving is cancelled', async () => {
    const { browser, router, confirm, answer } = setup({ unsaved: true });
    browser.link('#/mods');
    await settle();
    expect(confirm).toHaveBeenCalledOnce();
    expect(router.current()).toBe('#/overview');

    answer(false);
    await settle();
    expect(browser.hash).toBe('#/overview');
    expect(router.current()).toBe('#/overview');
    expect(confirm).toHaveBeenCalledOnce();
  });

  it('shows the new page when leaving is confirmed', async () => {
    const { browser, router, answer } = setup({ unsaved: true });
    browser.link('#/mods');
    await settle();
    answer(true);
    await settle();
    expect(router.current()).toBe('#/mods');
    expect(browser.hash).toBe('#/mods');
  });

  it('undoes a cancelled Back by stepping forward again', async () => {
    const { browser, router, confirm, changes, answer } = setup();
    browser.link('#/mods');
    await settle();
    changes.unsaved = true;

    browser.go(-1);
    await settle();
    expect(confirm).toHaveBeenCalledOnce();
    expect(router.current()).toBe('#/mods');
    answer(false);
    await settle();
    expect(browser.at).toBe(1);
    expect(router.current()).toBe('#/mods');
  });

  it('ignores a second route change while the question is open', async () => {
    const { browser, router, confirm, answer } = setup({ unsaved: true });
    browser.link('#/mods');
    await settle();
    browser.link('#/backups');
    await settle();
    expect(confirm).toHaveBeenCalledOnce();
    expect(browser.hash).toBe('#/mods');

    answer(true);
    await settle();
    expect(router.current()).toBe('#/mods');
  });

  it('asks before another query of the same page too, by Back, Forward and link', async () => {
    const { browser, router, confirm, changes, answer } = setup();
    // The file editor: file a opened by link, the page without a file, then file b.
    for (const hash of ['#/config/files?path=a', '#/config/files', '#/config/files?path=b']) {
      browser.link(hash);
      await settle();
    }
    expect(confirm).not.toHaveBeenCalled();

    // Back would show the page without b, so b's changes stay until the user decides.
    changes.unsaved = true;
    browser.go(-1);
    await settle();
    expect(confirm).toHaveBeenCalledOnce();
    expect(router.current()).toBe('#/config/files?path=b');
    answer(false);
    await settle();
    expect(browser.hash).toBe('#/config/files?path=b');
    expect(router.current()).toBe('#/config/files?path=b');

    // Discarded, then back to a, which is changed in turn.
    browser.go(-1);
    await settle();
    answer(true);
    await settle();
    expect(router.current()).toBe('#/config/files');
    changes.unsaved = false;
    browser.go(-1);
    await settle();
    expect(router.current()).toBe('#/config/files?path=a');
    expect(confirm).toHaveBeenCalledTimes(2);

    changes.unsaved = true;
    browser.go(1);
    await settle();
    expect(confirm).toHaveBeenCalledTimes(3);
    answer(false);
    await settle();
    expect(browser.hash).toBe('#/config/files?path=a');

    browser.link('#/config/files?path=b');
    await settle();
    expect(confirm).toHaveBeenCalledTimes(4);
    expect(router.current()).toBe('#/config/files?path=a');
    answer(true);
    await settle();
    expect(router.current()).toBe('#/config/files?path=b');
  });

  it('replaces the query in place without asking and keeps the entry index', () => {
    const { browser, router, confirm } = setup({ unsaved: true });
    const listener = vi.fn();
    router.subscribe(listener);
    router.replaceQuery(new URLSearchParams({ name: 'types' }));
    expect(browser.entries).toEqual([{ hash: '#/overview?name=types', state: { index: 0 } }]);
    expect(router.current()).toBe('#/overview?name=types');
    expect(listener).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled();
  });
});
