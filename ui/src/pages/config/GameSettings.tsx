import { lazy, Suspense, useEffect, useState } from 'react';
import { parseSettings, renderSettings } from '../../../../src/shared/settings';
import { api } from '../../api';
import { Card, Field, Help, Loading, SettingsForm } from '../../components';
import { useAction, useLoad } from '../../hooks';
import { GamepadIcon } from '../../icons';

// The editor is by far the largest part of the UI, so it loads only when needed.
const CodeEditor = lazy(() => import('../../CodeEditor'));

/** The content's mission and its serverDZ.cfg entries, edited as serverDZ.cfg lines. */
export function GameSettings() {
  const { data, setData } = useLoad(api.config);
  const { data: missions } = useLoad(api.missions);
  const [mission, setMission] = useState('');
  const [settings, setSettings] = useState('');
  const { run, pending } = useAction();

  useEffect(() => {
    if (!data) return;
    setMission(data.content.mission);
    setSettings(renderSettings(data.content.settings));
  }, [data]);

  if (!data) {
    return (
      <Card>
        <Loading />
      </Card>
    );
  }

  const { content } = data;
  const dirty = mission !== content.mission || settings !== renderSettings(content.settings);
  const options = [...new Set([...(missions ?? []), content.mission])].sort();
  const found = missions?.includes(content.mission) ?? true;

  const save = () => {
    if (dirty && !pending) void run(async () => setData(await api.saveContent({ ...content, mission, settings: parseSettings(settings) })), 'Saved');
  };

  return (
    <SettingsForm title="Game settings" icon={GamepadIcon} dirty={dirty} pending={pending} onSave={save}>
      <div className="form-grid">
        <Field label="Mission">
          <select className="mono" value={mission} onChange={(event) => setMission(event.target.value)}>
            {options.map((option) => (
              <option key={option} value={option}>
                {option === content.mission && !found ? `${option} (not found)` : option}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="field">
        <span className="field-label">
          serverDZ.cfg
          <Help>Server name, player limit, passwords, query port and mission come from the other settings and are not set here.</Help>
        </span>
        <Suspense fallback={<Loading />}>
          <CodeEditor label="serverDZ.cfg" path="serverDZ.cfg" value={settings} onChange={setSettings} onSave={save} />
        </Suspense>
      </div>
    </SettingsForm>
  );
}
