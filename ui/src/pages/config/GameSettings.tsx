import { useEffect, useRef, useState } from 'react';
import { DEFAULT_INSTANCE } from '../../../../src/shared/defaults';
import { INSTANCE_BOUNDS } from '../../../../src/shared/limits';
import { parseSettings, renderSettings } from '../../../../src/shared/settings';
import type { ContentConfig } from '../../../../src/shared/types';
import type { EditorHandle } from '../../CodeEditor';
import { api } from '../../api';
import { useAction, useLoad } from '../../async';
import { CodeEditor, Field, Fields, FormSection, NumberInput, numberError, RetryBanner, Toggle } from '../../components';
import { GamepadIcon } from '../../icons';
import { argValue, withArgValue } from '../../launch';
import { ConfigChangedError, ConfigLoading, useConfig } from '../../session';
import { EditorConflict } from './EditorConflict';
import { useContentForm, useInstanceForm, type FormSpec } from './form';
import { SettingsForm } from './SettingsForm';

interface ServerForm {
  name: string;
  maxPlayers: string;
  password: string;
  autoStart: boolean;
  /** Empty for no limit */
  fpsLimit: string;
}

const FPS_LIMIT = '-limitFPS';
/** The highest frame limit the game takes */
const MAX_FPS = 200;

const SERVER: FormSpec<ServerForm> = {
  read: ({ name, maxPlayers, password, autoStart, launchArgs }) => ({
    name,
    maxPlayers: String(maxPlayers),
    password,
    autoStart,
    fpsLimit: argValue(launchArgs, FPS_LIMIT) ?? '',
  }),
  write: (form, instance) => ({
    ...instance,
    name: form.name.trim(),
    maxPlayers: Number(form.maxPlayers),
    password: form.password,
    autoStart: form.autoStart,
    launchArgs: withArgValue(instance.launchArgs, FPS_LIMIT, form.fpsLimit.trim() ? Number(form.fpsLimit) : undefined),
  }),
  problems: (form) => ({
    name: form.name.trim() ? undefined : 'Required',
    maxPlayers: numberError(form.maxPlayers, INSTANCE_BOUNDS.maxPlayers.min, INSTANCE_BOUNDS.maxPlayers.max),
    fpsLimit: form.fpsLimit.trim() ? numberError(form.fpsLimit, 1, MAX_FPS) : undefined,
  }),
};

const MISSION: FormSpec<{ mission: string }, ContentConfig> = {
  read: ({ mission }) => ({ mission }),
  write: ({ mission }, content) => ({ ...content, mission }),
};

/**
 * What players see of the server and what it runs: name, access and start from the instance
 * settings; mission and serverDZ.cfg entries from the content, which config packages carry. The
 * serverDZ.cfg text is saved together with the mission.
 */
export function GameSettings() {
  const server = useInstanceForm(SERVER);
  const mission = useContentForm(MISSION);
  const { config } = useConfig();
  const missionList = useLoad(api.missions);
  const missions = missionList.data;
  const { run, pending } = useAction();
  const editor = useRef<EditorHandle>(null);
  const [editorDirty, setEditorDirty] = useState(false);
  /** The serverDZ.cfg text was refused as changed elsewhere; the text typed here is kept */
  const [conflict, setConflict] = useState(false);
  const content = config?.content;
  const settingsText = content && renderSettings(content.settings);

  /** The editor starts with the text of its first render and follows later changes through its handle. */
  const editorText = useRef(settingsText);
  useEffect(() => {
    if (settingsText === undefined || settingsText === editorText.current) return;
    editorText.current = settingsText;
    editor.current?.setSaved(settingsText);
  }, [settingsText]);

  if (!server.draft || !mission.draft || !content || settingsText === undefined) return <ConfigLoading />;

  const { draft, problems, patch } = server;
  const contentDirty = mission.dirty || editorDirty;
  const canSave = (server.dirty || contentDirty) && !server.invalid && !pending;
  const options = [...new Set([...(missions ?? []), content.mission])].sort();
  const found = missions?.includes(content.mission) ?? true;

  /** The mission and the serverDZ.cfg text in one save of the content. */
  const writeContent = async () => {
    const snapshot = editor.current?.snapshot();
    try {
      await mission.write((next) => (snapshot ? { ...next, settings: parseSettings(snapshot.text) } : next));
    } catch (error) {
      if (error instanceof ConfigChangedError && editorDirty) setConflict(true);
      throw error;
    }
    snapshot?.saved();
    setConflict(false);
  };

  const save = () =>
    run(async () => {
      if (contentDirty) await writeContent();
      if (server.dirty) await server.write();
    }, 'Saved');

  const discard = () => {
    server.discard();
    mission.discard();
    editor.current?.discard();
    setConflict(false);
  };

  return (
    <SettingsForm
      title="Game settings"
      icon={GamepadIcon}
      dirty={server.dirty || contentDirty}
      invalid={server.invalid}
      pending={pending}
      onSave={() => void save()}
      onDiscard={discard}
    >
      <FormSection title="Server">
        <Fields>
          <Field label="Server name" error={problems.name} width="m">
            <input placeholder={DEFAULT_INSTANCE.name} value={draft.name} onChange={(event) => patch({ name: event.target.value })} />
          </Field>
          <Field label="Max players" error={problems.maxPlayers} width="xs">
            <NumberInput
              value={draft.maxPlayers}
              min={INSTANCE_BOUNDS.maxPlayers.min}
              max={INSTANCE_BOUNDS.maxPlayers.max}
              placeholder={String(DEFAULT_INSTANCE.maxPlayers)}
              onChange={(maxPlayers) => patch({ maxPlayers })}
            />
          </Field>
          <Field label="Join password" help="Empty means anyone can join." width="s">
            <input autoComplete="off" value={draft.password} onChange={(event) => patch({ password: event.target.value })} />
          </Field>
        </Fields>
        <Toggle
          label="Start automatically"
          checked={draft.autoStart}
          onChange={(autoStart) => patch({ autoStart })}
        />
      </FormSection>

      <FormSection title="Performance">
        <Field
          label="Server FPS limit"
          help="A ceiling only: under load a server runs far below it. Empty means no limit: an empty server then renders thousands of frames per second and keeps a CPU core busy."
          error={problems.fpsLimit}
          width="xs"
        >
          <NumberInput value={draft.fpsLimit} min={1} max={MAX_FPS} unit="FPS" placeholder="None" onChange={(fpsLimit) => patch({ fpsLimit })} />
        </Field>
      </FormSection>

      <FormSection title="Mission" help="Mission and serverDZ.cfg belong to the content, which config packages carry from one instance to another.">
        {/* Without the list only the current mission can be picked. */}
        {missionList.error && <RetryBanner error={missionList.error} onRetry={() => void missionList.reload()} />}
        <Field label="Mission folder" width="m">
          <select className="mono" value={mission.draft.mission} onChange={(event) => mission.patch({ mission: event.target.value })}>
            {options.map((option) => (
              <option key={option} value={option}>
                {option === content.mission && !found ? `${option} (not found)` : option}
              </option>
            ))}
          </select>
        </Field>
      </FormSection>

      <FormSection
        title="serverDZ.cfg"
        help="Server name, player limit, passwords, query port and mission come from the settings above and are not set here. The logging entries have switches under Backups & logs."
      >
        {conflict && editorDirty && (
          <EditorConflict
            path="serverDZ.cfg"
            message="serverDZ.cfg was changed elsewhere. Your text is kept; saving it replaces the other change."
            saved={settingsText}
            savedLabel="Saved"
            editor={editor}
          />
        )}
        <CodeEditor label="serverDZ.cfg" path="serverDZ.cfg" initial={settingsText} handle={editor} onDirty={setEditorDirty} onSave={() => canSave && void save()} />
      </FormSection>
    </SettingsForm>
  );
}
