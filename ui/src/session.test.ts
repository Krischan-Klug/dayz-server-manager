import { describe, expect, it, vi } from 'vitest';
import type { ConfigState } from '../../src/shared/types';
import { ApiError } from './api';
import { ConfigChangedError, saveConfig } from './session';

const config = (instance: string) => ({ revisions: { instance, content: 'c1' } }) as ConfigState;

const stale = () => new ApiError(409, 'Changed', { error: 'Changed', stale: true });

/** A held config that every answer replaces at once, as the provider does; a reload brings `onServer`. */
function saving(initial: ConfigState | undefined, onServer = config('elsewhere')) {
  let held = initial;
  return {
    latest: () => held,
    apply: vi.fn((next: ConfigState) => {
      held = next;
    }),
    reload: vi.fn(async () => {
      held = onServer;
      return onServer;
    }),
  };
}

describe('saveConfig', () => {
  it('builds the save on the config held now and keeps the answer', async () => {
    const options = saving(config('i1'));
    const send = vi.fn(async () => config('i2'));
    await saveConfig(options, send);
    expect(send).toHaveBeenCalledWith(config('i1'));
    expect(options.apply).toHaveBeenCalledWith(config('i2'));
    expect(options.reload).not.toHaveBeenCalled();
  });

  it('builds a second save in a row on the answer to the first', async () => {
    const options = saving(config('i1'));
    const send = vi.fn(async (held: ConfigState) => config(`${held.revisions.instance}+`));
    await saveConfig(options, send);
    await saveConfig(options, send);
    expect(send).toHaveBeenLastCalledWith(config('i1+'));
    expect(options.latest()).toEqual(config('i1++'));
  });

  it('reloads and fails with ConfigChangedError when the save is refused as outdated', async () => {
    const options = saving(config('i1'));
    const send = vi.fn(async () => {
      throw stale();
    });
    await expect(saveConfig(options, send)).rejects.toBeInstanceOf(ConfigChangedError);
    expect(send).toHaveBeenCalledOnce();
    expect(options.reload).toHaveBeenCalledOnce();
    expect(options.apply).not.toHaveBeenCalled();
  });

  it('with retry builds the refused save once more on the reloaded config', async () => {
    const options = saving(config('i1'), config('i2'));
    const send = vi.fn(async (held: ConfigState) => {
      if (held.revisions.instance === 'i1') throw stale();
      return config(`${held.revisions.instance}+`);
    });
    await saveConfig(options, send, { retry: true });
    expect(send).toHaveBeenLastCalledWith(config('i2'));
    expect(options.latest()).toEqual(config('i2+'));
  });

  it('with retry fails when the second save is refused too', async () => {
    const options = saving(config('i1'));
    const send = vi.fn(async () => {
      throw stale();
    });
    await expect(saveConfig(options, send, { retry: true })).rejects.toThrow('keeps changing');
    expect(send).toHaveBeenCalledTimes(2);
    expect(options.reload).toHaveBeenCalledTimes(2);
  });

  it('passes other failures on without reloading', async () => {
    const options = saving(config('i1'));
    const refused = new ApiError(409, 'Another operation is in progress', { error: 'Another operation is in progress' });
    await expect(saveConfig(options, async () => Promise.reject(refused))).rejects.toBe(refused);
    expect(options.reload).not.toHaveBeenCalled();
  });

  it('refuses to save before the config is loaded', async () => {
    const send = vi.fn();
    await expect(saveConfig(saving(undefined), send)).rejects.toThrow('not loaded');
    expect(send).not.toHaveBeenCalled();
  });
});
