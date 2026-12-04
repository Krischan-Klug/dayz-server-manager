import { useCallback, useEffect, useRef, useState } from 'react';
import type { ContentConfig, InstanceConfig } from '../../../../src/shared/types';
import { useAction } from '../../async';
import { useConfig } from '../../session';

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A problem of a list field: what is wrong, and the rows it is about, to mark them. */
export interface ListProblem {
  message: string;
  /** By index */
  rows: number[];
  /** Which input of those rows, where a row has several */
  input?: string;
}

/** The problems of a form by field, a `ListProblem` for a list; a field without one is fine. */
export type Problems<F> = { [K in keyof F]?: (F[K] extends readonly unknown[] ? ListProblem : string) | undefined };

/** A form over part of the instance settings (`C` = `InstanceConfig`) or of the content. */
export interface FormSpec<F extends object, C = InstanceConfig> {
  /** The form's fields from the saved settings. Numbers are text, so half-typed values stay as typed. */
  read: (saved: C) => F;
  /** The settings with the form applied; only called without problems */
  write: (form: F, saved: C) => C;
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

/** A form over part of the instance settings. */
export function useInstanceForm<F extends object>(spec: FormSpec<F>) {
  const { config, saveInstance } = useConfig();
  return useConfigForm(spec, config?.instance, saveInstance);
}

/** A form over part of the content. */
export function useContentForm<F extends object>(spec: FormSpec<F, ContentConfig>) {
  const { config, saveContent } = useConfig();
  return useConfigForm(spec, config?.content, saveContent);
}

/**
 * A form over part of the config. It saves on top of the shared config, so the fields of other
 * sections are never written back from an old copy. `props` saves with a toast for the outcome;
 * `write` throws instead, for a card that saves several forms at once.
 */
function useConfigForm<F extends object, C>(spec: FormSpec<F, C>, config: C | undefined, saveConfig: (update: (saved: C) => C) => Promise<void>) {
  const { run, pending } = useAction();
  const saved = config && spec.read(config);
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

  /** Saves the form; `along` adds changes of the card outside the form to the same save */
  const write = async (along: (next: C) => C = (next) => next): Promise<void> => {
    if (!draft || invalid) throw new Error('Check the marked fields');
    let next: C | undefined;
    await saveConfig((saved) => (next = along(spec.write(draft, saved))));
    const written = spec.read(next!);
    setState({ base: written, draft: written });
  };
  /** The props of a `SettingsForm` that holds only this form; it saves with a toast for the outcome */
  const props = { dirty, invalid, pending, onSave: () => void run(() => write(), 'Saved'), onDiscard: discard };

  return { draft, problems, invalid, dirty, patch, discard, write, props };
}
