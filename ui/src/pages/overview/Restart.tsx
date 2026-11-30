import { useState, type FormEvent } from 'react';
import type { RestartReason, Status } from '../../../../src/shared/types';
import { api } from '../../api';
import { Button, Card, Empty, formatCountdown, formatWhen } from '../../components';
import { useAction, useNow, useRefreshStatus } from '../../hooks';
import { RestartIcon } from '../../icons';
import { isUp } from '../../ServerControls';

/** What the restart is for, in the words of the in-game warning. */
function describe(reason: RestartReason): string {
  switch (reason.kind) {
    case 'schedule':
      return 'Scheduled restart';
    case 'manual':
      return 'Manual restart';
    case 'game':
      return 'Game update';
    case 'mods':
      return `Mod update (${reason.mods.map((mod) => mod.title).join(', ')})`;
  }
}

export function RestartCard({ status }: { status: Status }) {
  const plan = status.restart;
  const { run, pending } = useAction();
  const refresh = useRefreshStatus();

  const cancel = async () => {
    if (await run(api.cancelRestart, 'Restart cancelled')) await refresh();
  };

  return (
    <Card
      title="Next restart"
      icon={RestartIcon}
      actions={
        plan && (
          <Button variant="ghost" disabled={pending} onClick={() => void cancel()}>
            Cancel
          </Button>
        )
      }
    >
      {plan ? (
        <>
          <Countdown at={plan.at} />
          <ul className="reasons">
            {plan.reasons.map((reason) => (
              <li key={reason.kind}>{describe(reason)}</li>
            ))}
          </ul>
        </>
      ) : (
        <Empty>None planned</Empty>
      )}
      {!plan && isUp(status) && <PlanForm />}
    </Card>
  );
}

/** Ticks on its own so the rest of the page does not re-render every second. */
function Countdown({ at }: { at: string }) {
  const now = useNow();
  return (
    <div className="countdown">
      <strong>{formatWhen(at)}</strong>
      <span className="hint">in {formatCountdown(at, now)}</span>
    </div>
  );
}

function PlanForm() {
  const [minutes, setMinutes] = useState(15);
  const { run, pending } = useAction();
  const refresh = useRefreshStatus();
  const valid = Number.isInteger(minutes) && minutes >= 1 && minutes <= 24 * 60;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await run(() => api.planRestart(minutes), 'Restart planned')) await refresh();
  };

  return (
    <form className="row card-foot" onSubmit={submit}>
      <label className="row">
        Restart in
        <input
          className="minutes"
          type="number"
          min={1}
          max={24 * 60}
          value={Number.isNaN(minutes) ? '' : minutes}
          onChange={(event) => setMinutes(event.target.valueAsNumber)}
        />
        min
      </label>
      <Button type="submit" disabled={pending || !valid}>
        Plan
      </Button>
    </form>
  );
}
