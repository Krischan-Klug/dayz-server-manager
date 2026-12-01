// The in-game restart warning, shared so the UI previews exactly what players will read.
import { fill } from './messages.js';
import type { RestartReason } from './types.js';

function describe(reason: RestartReason): string {
  switch (reason.kind) {
    case 'schedule':
      return 'scheduled restart';
    case 'manual':
      return 'manual restart';
    case 'game':
      return 'game update';
    case 'mods':
      return `mod update (${reason.mods.map((mod) => mod.title).join(', ')})`;
  }
}

export const reasonText = (reasons: RestartReason[]) => reasons.map(describe).join(', ');

/** The warning template with `{minutes}` and `{reason}` replaced. */
export const restartMessage = (template: string, minutes: number, reasons: RestartReason[]) =>
  fill(template, { minutes: String(minutes), reason: reasonText(reasons) });
