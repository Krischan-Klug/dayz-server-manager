import { useState, type FormEvent } from 'react';
import { capitalized } from '../../../../src/shared/format';
import { RESTART_PLAN_MINUTES } from '../../../../src/shared/limits';
import { describeReason } from '../../../../src/shared/restart';
import type { RestartReason } from '../../../../src/shared/types';
import { api } from '../../api';
import { useAction, useNow } from '../../async';
import { Button, Card, Empty, NumberInput, numberError } from '../../components';
import { formatCountdown, formatWhen } from '../../format';
import { RestartIcon } from '../../icons';
import { useCan } from '../../session';
import { isUp, useRefreshStatus, useStatusOf } from '../../status';

/** What the restart is for, in the words of the in-game warning, as a line of its own. */
const describe = (reason: RestartReason) => capitalized(describeReason(reason));

export function RestartCard() {
  const { plan, up } = useStatusOf(({ status }) => ({ plan: status?.restart ?? null, up: status ? isUp(status) : false }));
  const { run, pending } = useAction();
  const refresh = useRefreshStatus();
  const control = useCan('server');

  const cancel = async () => {
    if (await run(api.cancelRestart, 'Restart cancelled')) await refresh();
  };

  return (
    <Card
      title="Next restart"
      icon={RestartIcon}
      actions={
        plan &&
        control && (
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
      {!plan && up && control && <PlanForm />}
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
  const [minutes, setMinutes] = useState('15');
  const { run, pending } = useAction();
  const refresh = useRefreshStatus();
  const valid = numberError(minutes, RESTART_PLAN_MINUTES.min, RESTART_PLAN_MINUTES.max) === undefined;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (valid && (await run(() => api.planRestart(Number(minutes)), 'Restart planned'))) await refresh();
  };

  return (
    <form className="row card-foot" onSubmit={submit}>
      <span>Restart in</span>
      <NumberInput aria-label="Minutes until the restart" value={minutes} min={RESTART_PLAN_MINUTES.min} max={RESTART_PLAN_MINUTES.max} unit="min" onChange={setMinutes} />
      <Button type="submit" disabled={pending || !valid}>
        Plan
      </Button>
    </form>
  );
}
