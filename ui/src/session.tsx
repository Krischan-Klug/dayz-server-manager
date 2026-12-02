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

export function ConfigProvider({ children }: { children: ReactNode }) {
  const allowed = useCan('config');
  const { data: config, error, reload, setData } = useLoad(async () => (allowed ? api.config() : undefined));
  const latest = useRef(config);
  latest.current = config;

  const save = useCallback(
    async (send: (revisions: ConfigState['revisions']) => Promise<ConfigState>) => {
      if (!latest.current) throw new Error('The config is not loaded yet');
      try {
        setData(await send(latest.current.revisions));
      } catch (error) {
        if (!isStale(error)) throw error;
        await reload();
        throw new Error('Changed elsewhere in the meantime. Reloaded with your changes kept; check them and save again.');
      }
    },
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
