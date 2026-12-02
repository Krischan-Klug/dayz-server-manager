// The signed-in user and, for roles that may change it, the config shared by all pages.
import { createContext, useCallback, useContext, useMemo, useRef, type ReactNode } from 'react';
import { can, type Permission } from '../../src/shared/roles';
import type { ConfigState, ContentConfig, InstanceConfig, SessionUser } from '../../src/shared/types';
import { api, isStale } from './api';
import { useLoad } from './async';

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
  /** Saves on top of the config held here; a save refused as outdated reloads it and fails */
  saveInstance: (instance: InstanceConfig) => Promise<void>;
  saveContent: (content: ContentConfig) => Promise<void>;
}

const ConfigContext = createContext<SharedConfig | null>(null);

/** The config, loaded once for the whole UI and replaced by every save. Only for roles that may change the config. */
export function useConfig(): SharedConfig {
  const shared = useContext(ConfigContext);
  if (!shared) throw new Error('No config');
  return shared;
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
 * Sends a save with the revisions of the config held now and keeps its answer. A save refused as
 * outdated reloads the config and fails with `ConfigChangedError`; the forms keep their drafts.
 */
export async function saveConfig(
  { latest, apply, reload }: ConfigSaving,
  send: (revisions: ConfigState['revisions']) => Promise<ConfigState>,
): Promise<void> {
  const config = latest();
  if (!config) throw new Error('The config is not loaded yet');
  try {
    apply(await send(config.revisions));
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
    (send: (revisions: ConfigState['revisions']) => Promise<ConfigState>) =>
      saveConfig(
        {
          latest: () => latest.current,
          // At once, so a save that follows in the same handler sends the new revisions.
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
      saveInstance: (instance) => save((revisions) => api.saveInstance({ revision: revisions.instance, instance })),
      saveContent: (content) => save((revisions) => api.saveContent({ revision: revisions.content, content })),
    }),
    [config, error, reload, save],
  );

  return <ConfigContext.Provider value={value}>{children}</ConfigContext.Provider>;
}
