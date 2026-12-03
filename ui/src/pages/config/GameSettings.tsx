import { useEffect, useRef, useState } from 'react';
import { DEFAULT_INSTANCE } from '../../../../src/config/defaults';
import { argValue, withArgValue } from '../../../../src/shared/launch';
import { INSTANCE_BOUNDS } from '../../../../src/shared/limits';
import { parseSettings, renderSettings } from '../../../../src/shared/settings';
import type { EditorHandle } from '../../CodeEditor';
import { api } from '../../api';
import { useAction, useLoad } from '../../async';
import { Banner, Button, CodeEditor, CompareView, ConfigLoading, Field, Fields, FormSection, NumberInput, numberError, SettingsForm, Toggle } from '../../components';
import { GamepadIcon } from '../../icons';
import { CompareDialog } from '../../confirm';
import { ConfigChangedError, useConfig } from '../../session';
import { useInstanceForm, type FormSpec } from './form';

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

/**
 * What players see of the server and what it runs: name, access and start from the instance
 * settings; mission and serverDZ.cfg entries from the content, which config packages carry.
 */
export function GameSettings() {
  const server = useInstanceForm(SERVER);
  const { config, saveContent } = useConfig();
  const { data: missions } = useLoad(api.missions);
  const { run, pending } = useAction();
  const editor = useRef<EditorHandle>(null);
  const [editorDirty, setEditorDirty] = useState(false);
  /** The mission as chosen, and as saved when the choice was made */
  const [mission, setMission] = useState<{ base: string; draft: string }>();
  /** The serverDZ.cfg text was refused as changed elsewhere; the text typed here is kept */
  const [conflict, setConflict] = useState(false);
  /** The text typed here, compared with the saved one */
  const [comparing, setComparing] = useState<string>();
  const content = config?.content;
  const savedMission = content?.mission;
  const settingsText = content && renderSettings(content.settings);

  // When the content changes underneath, as after a save refused as outdated, what was changed here stays.
  useEffect(() => {
    if (savedMission === undefined) return;
    setMission((current) => ({ base: savedMission, draft: current && current.draft !== current.base ? current.draft : savedMission }));
  }, [savedMission]);

  /** The editor starts with the text of its first render and follows later changes through its handle. */
  const editorText = useRef(settingsText);
  useEffect(() => {
    if (settingsText === undefined || settingsText === editorText.current) return;
    editorText.current = settingsText;
    editor.current?.setSaved(settingsText);
  }, [settingsText]);

  if (!server.draft || !content || !mission || settingsText === undefined) return <ConfigLoading />;

  const { draft, problems, patch } = server;
  const missionDirty = mission.draft !== mission.base;
  const contentDirty = missionDirty || editorDirty;
  const canSave = (server.dirty || contentDirty) && !server.invalid && !pending;
  const options = [...new Set([...(missions ?? []), content.mission])].sort();
  const found = missions?.includes(content.mission) ?? true;

  const save = () =>
    run(async () => {
      if (contentDirty) {
        const snapshot = editor.current?.snapshot();
        const settings = snapshot ? parseSettings(snapshot.text) : content.settings;
        try {
          await saveContent({ ...content, mission: mission.draft, settings });
        } catch (error) {
          if (error instanceof ConfigChangedError && editorDirty) setConflict(true);
          throw error;
        }
        snapshot?.saved();
        setConflict(false);
        setMission({ base: mission.draft, draft: mission.draft });
      }
      if (server.dirty) await server.write();
    }, 'Saved');

  const discard = () => {
    server.discard();
    setMission({ ...mission, draft: mission.base });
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
        <Field label="Mission folder" width="m">
          <select className="mono" value={mission.draft} onChange={(event) => setMission({ ...mission, draft: event.target.value })}>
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
        help="Server name, player limit, passwords, query port and mission come from the settings above and are not set here. The logging entries have switches under Backups and logs."
      >
        {conflict && editorDirty && (
          <Banner kind="warn">
            <div className="row wrap">
              <span className="grow">serverDZ.cfg was changed elsewhere. Your text is kept; saving it replaces the other change.</span>
              <Button variant="ghost" onClick={() => setComparing(editor.current?.snapshot().text)}>
                Compare
              </Button>
            </div>
          </Banner>
        )}
        <CodeEditor label="serverDZ.cfg" path="serverDZ.cfg" initial={settingsText} handle={editor} onDirty={setEditorDirty} onSave={() => canSave && void save()} />
        {comparing !== undefined && (
          <CompareDialog path="serverDZ.cfg" labels={['Saved', 'Yours']} onClose={() => setComparing(undefined)}>
            <CompareView path="serverDZ.cfg" current={settingsText} next={comparing} />
          </CompareDialog>
        )}
      </FormSection>
    </SettingsForm>
  );
}
