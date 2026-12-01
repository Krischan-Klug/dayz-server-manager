import { useCallback, useEffect, useRef, useState } from 'react';
import type { InstanceConfig } from '../../../../src/shared/types';
import { useAction, useConfig } from '../../hooks';

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The problems of a form by field; a field without one is fine. */
export type Problems<F> = Partial<Record<keyof F, string | undefined>>;

export interface FormSpec<F extends object> {
  /** The form's fields from the saved settings. Numbers are text, so half-typed values stay as typed. */
  read: (instance: InstanceConfig) => F;
  /** The settings with the form applied; only called without problems */
  write: (form: F, instance: InstanceConfig) => InstanceConfig;
  problems?: (form: F) => Problems<F>;
}

/**
 * Fields the user changed keep the draft's value; the others take the new saved one. So a reload,
 * after a save elsewhere, keeps what is being typed.
 */
export function rebase<F extends object>(draft: F, base: F, saved: F): F {
  const next = { ...saved };
  for (const key of Object.keys(saved) as (keyof F)[]) if (!same(draft[key], base[key])) next[key] = draft[key];
  return next;
}

/**
 * A form over part of the instance settings. It saves on top of the shared config, so the fields
 * of other sections are never written back from an old copy.
 */
export function useInstanceForm<F extends object>(spec: FormSpec<F>) {
  const { config, saveInstance } = useConfig();
  const { run, pending } = useAction();
  const saved = config && spec.read(config.instance);
  /** The draft and the saved values it started from */
  const [state, setState] = useState<{ base: F; draft: F }>();
  const latest = useRef(saved);
  latest.current = saved;
  const savedKey = JSON.stringify(saved);

  useEffect(() => {
    const next = latest.current;
    if (!next) return;
    setState((current) => ({ base: next, draft: current ? rebase(current.draft, current.base, next) : next }));
  }, [savedKey]);

  const draft = state?.draft;
  const problems: Problems<F> = (draft && spec.problems?.(draft)) ?? {};
  const invalid = Object.values(problems).some(Boolean);
  const dirty = draft !== undefined && saved !== undefined && !same(draft, saved);

  const patch = useCallback((changes: Partial<F>) => setState((current) => current && { ...current, draft: { ...current.draft, ...changes } }), []);
  const discard = useCallback(() => setState((current) => current && { ...current, draft: current.base }), []);

  const save = async () => {
    if (!config || !draft || invalid) return;
    const instance = spec.write(draft, config.instance);
    if (await run(() => saveInstance(instance), 'Saved')) {
      const written = spec.read(instance);
      setState({ base: written, draft: written });
    }
  };

  return { draft, problems, invalid, dirty, pending, patch, discard, save: () => void save() };
}
