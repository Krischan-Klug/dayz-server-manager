// The signed-in user and, for roles that may change it, the config shared by all pages.
import { createContext, useCallback, useContext, useMemo, useRef, type ReactNode } from 'react';
import { can, type Permission } from '../../src/shared/roles';
import type { ConfigState, ContentConfig, InstanceConfig, SessionUser } from '../../src/shared/types';
import { api, isStale } from './api';
import { useLoad } from './async';
import { LoadingCard } from './components';

export const UserContext = createContext<SessionUser | null>(null);

/** The signed-in user. */
export function useUser(): SessionUser {
  const user = useContext(UserContext);
  if (!user) throw new Error('Not signed in');
  return user;
}

/** Whether the signed-in user's role allows this; what it does not allow is not shown. */
export const useCan = (permission: Permission) => can(useUser().role, permission);

interface SharedConfig {
  config: ConfigState | undefined;
  error: string | undefined;
  reload: () => Promise<void>;
  /**
   * Saves what `update` makes of the instance settings as saved last, so two saves in a row
   * never undo each other; a save refused as outdated reloads the config and fails
   */
  saveInstance: (update: (saved: InstanceConfig) => InstanceConfig) => Promise<void>;
  /** As `saveInstance`, for the content */
  saveContent: (update: (saved: ContentConfig) => ContentConfig) => Promise<void>;
}

const ConfigContext = createContext<SharedConfig | null>(null);

/** The config, loaded once for the whole UI and replaced by every save. Only for roles that may change the config. */
export function useConfig(): SharedConfig {
  const shared = useContext(ConfigContext);
  if (!shared) throw new Error('No config');
  return shared;
}

/** In place of a section that waits for the shared config. */
export function ConfigLoading() {
  const { error, reload } = useConfig();
  return <LoadingCard error={error} onRetry={() => void reload()} />;
}

/** A save refused because the config changed elsewhere; the config has been reloaded meanwhile. */
export class ConfigChangedError extends Error {
  constructor() {
    super('Changed elsewhere in the meantime. Reloaded with your changes kept; check them and save again.');
  }
}

interface ConfigSaving {
  /** The config held now */
  latest: () => ConfigState | undefined;
  /** Takes the config a save answered with */
  apply: (config: ConfigState) => void;
  reload: () => Promise<void>;
}

/**
 * Sends a save built on the config held now, with its revisions, and keeps the answer. A save
 * refused as outdated reloads the config and fails with `ConfigChangedError`; the forms keep their drafts.
 */
export async function saveConfig({ latest, apply, reload }: ConfigSaving, send: (config: ConfigState) => Promise<ConfigState>): Promise<void> {
  const config = latest();
  if (!config) throw new Error('The config is not loaded yet');
  try {
    apply(await send(config));
  } catch (error) {
    if (!isStale(error)) throw error;
    await reload();
    throw new ConfigChangedError();
  }
}

export function ConfigProvider({ children }: { children: ReactNode }) {
  const allowed = useCan('config');
  const { data: config, error, reload, setData } = useLoad(async () => (allowed ? api.config() : undefined));
  const latest = useRef(config);
  latest.current = config;

  const save = useCallback(
    (send: (config: ConfigState) => Promise<ConfigState>) =>
      saveConfig(
        {
          latest: () => latest.current,
          // At once, so a save that follows in the same handler builds on this one.
          apply: (next) => {
            latest.current = next;
            setData(next);
          },
          reload,
        },
        send,
      ),
    [reload, setData],
  );

  const value = useMemo<SharedConfig>(
    () => ({
      config,
      error,
      reload,
      saveInstance: (update) => save(({ revisions, instance }) => api.saveInstance({ revision: revisions.instance, instance: update(instance) })),
      saveContent: (update) => save(({ revisions, content }) => api.saveContent({ revision: revisions.content, content: update(content) })),
    }),
    [config, error, reload, save],
  );

  return <ConfigContext.Provider value={value}>{children}</ConfigContext.Provider>;
}
