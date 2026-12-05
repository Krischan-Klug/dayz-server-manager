// The editors of a mod's settings, one per kind of field (see `ModField`), and the fields of a
// section: switches as rows, short values side by side, lists, tables and JSON in full width, and the
// fields whose condition does not hold folded away under their reason.
import { createContext, useContext, useEffect, useId, useState, type ReactNode } from 'react';
import { colorParts, colorValue, conditionHolds, hasAlpha, sameValue, settingKey, valueAt } from '../../../../../src/shared/modSettings';
import type { ModField, ModPath, ModScalar } from '../../../../../src/shared/types';
import { Badge, Button, classes, CodeEditor, Help, IconButton, Toggle } from '../../../components';
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, TrashIcon } from '../../../icons';
import { newRow, type Draft } from './draft';

/** What the editors of a tab share: the draft and how to change it, and where problems are reported. */
interface Editing {
  draft: Draft;
  setValue: (file: string, path: ModPath, value: unknown) => void;
  /** Reports what is wrong with what a field holds as typed, undefined once it is fine; Save waits for none */
  report: (key: string, problem: string | undefined) => void;
  /** Changes when the draft is set anew, as after a load or Discard: editors that keep their own text start again */
  generation: number;
  /** The path of each file in the server folder, by id */
  paths: Record<string, string>;
}

export const EditingContext = createContext<Editing | null>(null);
const useEditing = () => useContext(EditingContext)!;

/** Keeps the tab told what is wrong with a field as typed, until it is fixed or the field is gone. */
function useProblem(key: string, problem: string | undefined) {
  const { report } = useEditing();
  useEffect(() => report(key, problem), [key, problem, report]);
  useEffect(() => () => report(key, undefined), [key, report]);
}

// --- Single values -------------------------------------------------------------

interface InputProps<T> {
  id?: string;
  field: ModField;
  value: T;
  onChange: (value: T) => void;
  /** What is wrong with the text typed, undefined once it is fine */
  onProblem: (problem: string | undefined) => void;
  /** The accessible name, where no label names the input, as in a table */
  label?: string;
}

/** The problem with a typed number, or undefined. */
function numberProblem(text: string, field: Extract<ModField, { kind: 'number' }>): string | undefined {
  if (text.trim() === '') return 'Required';
  const value = Number(text);
  if (!Number.isFinite(value)) return 'A number';
  if (field.step !== undefined && Number.isInteger(field.step) && !Number.isInteger(value)) return 'A whole number';
  if (field.min !== undefined && value < field.min) return `At least ${field.min}`;
  if (field.max !== undefined && value > field.max) return `At most ${field.max}`;
  return undefined;
}

/**
 * Text that stands for a value: kept as typed, taken over as a value once it reads as one, and set
 * anew when the value changes from outside, such as a row moved up.
 */
function useTyped<T>(value: T, format: (value: T) => string, parse: (text: string) => { value: T } | { problem: string }, onChange: (value: T) => void, onProblem: (problem: string | undefined) => void) {
  const [text, setText] = useState(() => format(value));
  useEffect(() => {
    const read = parse(text);
    if (!('value' in read) || !sameValue(read.value, value)) setText(format(value));
    // Only a change of the value from outside sets the text; typing changes the value through it.
  }, [value]);
  const type = (next: string) => {
    setText(next);
    const read = parse(next);
    onProblem('problem' in read ? read.problem : undefined);
    if ('value' in read && !sameValue(read.value, value)) onChange(read.value);
  };
  return [text, type] as const;
}

function NumberField({ id, field, value, onChange, onProblem, label }: InputProps<number>) {
  const number = field as Extract<ModField, { kind: 'number' }>;
  const [text, type] = useTyped<number>(
    value,
    String,
    (typed) => {
      const problem = numberProblem(typed, number);
      return problem ? { problem } : { value: Number(typed) };
    },
    onChange,
    onProblem,
  );
  return (
    <span className="number-input">
      <input
        id={id}
        type="number"
        step={number.step ?? 'any'}
        min={number.min}
        max={number.max}
        aria-label={label}
        disabled={field.readOnly}
        value={text}
        onChange={(event) => type(event.target.value)}
      />
      {number.unit && <span className="unit">{number.unit}</span>}
    </span>
  );
}

function SwitchField({ field, value, onChange, label }: InputProps<boolean | number>) {
  const on = value === true || value === 1;
  const set = (next: boolean) => onChange(typeof value === 'boolean' ? next : next ? 1 : 0);
  if (label) return <input type="checkbox" role="switch" aria-label={label} checked={on} disabled={field.readOnly} onChange={(event) => set(event.target.checked)} />;
  return <Toggle label={field.label} checked={on} disabled={field.readOnly} onChange={set} />;
}

function SelectField({ id, field, value, onChange, label }: InputProps<ModScalar>) {
  const { options } = field as Extract<ModField, { kind: 'select' }>;
  // A value the choices do not name stays choosable, so the file's value is never lost by looking.
  const all = options.some((option) => option.value === value) ? options : [...options, { value, label: `${String(value)} (not one of the choices)` }];
  return (
    <select id={id} aria-label={label} disabled={field.readOnly} value={all.findIndex((option) => option.value === value)} onChange={(event) => onChange(all[Number(event.target.value)]!.value)}>
      {all.map((option, index) => (
        <option key={index} value={index}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

function ColorField({ id, field, value, onChange, onProblem, label }: InputProps<string | number>) {
  const { format } = field as Extract<ModField, { kind: 'color' }>;
  const parts = colorParts(value, format) ?? { rgb: '#ffffff', alpha: 255 };
  const opacity = { ...field, kind: 'number', min: 0, max: 100, step: 1, unit: '%' } as ModField;
  return (
    <span className="row color-input">
      <input
        id={id}
        type="color"
        aria-label={label ?? `${field.label}: colour`}
        disabled={field.readOnly}
        value={parts.rgb}
        onChange={(event) => onChange(colorValue(event.target.value, parts.alpha, format, value))}
      />
      {hasAlpha(value) && (
        <NumberField
          field={opacity}
          label={`${label ?? field.label}: opacity`}
          value={Math.round((parts.alpha / 255) * 100)}
          onChange={(percent) => onChange(colorValue(parts.rgb, (percent / 100) * 255, format, value))}
          onProblem={onProblem}
        />
      )}
      {typeof value === 'string' && <code className="hint">{value}</code>}
    </span>
  );
}

/** The parts of a vector as the game writes it: x, height, z. */
const VECTOR = ['X', 'Height', 'Z'];

function VectorField({ field, value, onChange, onProblem, label }: InputProps<number[]>) {
  const { unit } = field as Extract<ModField, { kind: 'vector' }>;
  const [problems, setProblems] = useState<(string | undefined)[]>([]);
  useEffect(() => onProblem(problems.find(Boolean)), [problems, onProblem]);
  const part = { ...field, kind: 'number', unit } as ModField;
  return (
    <span className="row vector-input">
      {VECTOR.map((name, index) => (
        <NumberField
          key={name}
          field={part}
          label={`${label ?? field.label}: ${name}`}
          value={value[index]!}
          onChange={(number) => onChange(value.map((old, other) => (other === index ? number : old)))}
          onProblem={(problem) => setProblems((previous) => Object.assign([...previous], { [index]: problem }))}
        />
      ))}
    </span>
  );
}

function ListField({ id, field, value, onChange, onProblem, label }: InputProps<(string | number)[]>) {
  const { items } = field as Extract<ModField, { kind: 'list' }>;
  const [text, type] = useTyped<(string | number)[]>(
    value,
    (list) => list.join('\n'),
    (typed) => {
      const lines = typed
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      if (items === 'string') return { value: lines };
      const numbers = lines.map(Number);
      return numbers.every(Number.isFinite) ? { value: numbers } : { problem: 'Numbers only, one a line' };
    },
    onChange,
    onProblem,
  );
  return <textarea id={id} aria-label={label} className="mono" rows={Math.min(12, Math.max(3, value.length + 1))} spellCheck={false} disabled={field.readOnly} value={text} onChange={(event) => type(event.target.value)} />;
}

/** The JSON type of a value, which an edit keeps. */
const typeOf = (value: unknown) => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value);

/** Reads JSON text as a value of the same type as `like`. */
function parseJsonAs(text: string, like: unknown): { value: unknown } | { problem: string } {
  try {
    const value: unknown = JSON.parse(text);
    return typeOf(value) === typeOf(like) ? { value } : { problem: `JSON of the same type (${typeOf(like)})` };
  } catch (error) {
    return { problem: error instanceof Error ? error.message : 'Not JSON' };
  }
}

/** A value of a table cell no column describes: its JSON on one line. */
function JsonCell({ field, value, onChange, onProblem, label }: InputProps<unknown>) {
  const [text, type] = useTyped<unknown>(value, (cell) => JSON.stringify(cell), (typed) => parseJsonAs(typed, value), onChange, onProblem);
  return <input className="mono" aria-label={label} disabled={field.readOnly} value={text} onChange={(event) => type(event.target.value)} />;
}

/** A value that fits a table cell, by its kind; null for the kinds that are edited as a whole block. */
function ScalarInput(props: InputProps<unknown>) {
  const { field } = props;
  switch (field.kind) {
    case 'switch':
      return <SwitchField {...(props as InputProps<boolean | number>)} />;
    case 'number':
      return <NumberField {...(props as InputProps<number>)} />;
    case 'text':
      return <input id={props.id} aria-label={props.label} disabled={field.readOnly} value={props.value as string} maxLength={field.maxLength} onChange={(event) => props.onChange(event.target.value)} />;
    case 'select':
      return <SelectField {...(props as InputProps<ModScalar>)} />;
    case 'color':
      return <ColorField {...(props as InputProps<string | number>)} />;
    case 'vector':
      return <VectorField {...(props as InputProps<number[]>)} />;
    case 'list':
      return <ListField {...(props as InputProps<(string | number)[]>)} />;
    case 'json':
      return <JsonCell {...props} />;
    default:
      return null;
  }
}

// --- Fields -------------------------------------------------------------------

interface FieldProps {
  field: ModField;
  file: string;
  /** Where the field's path starts: the root of the file, or an object field */
  base: ModPath;
}

/** A field's label with what marks it: not described, its help. */
function LabelLine({ id, field }: { id?: string; field: ModField }) {
  return (
    <span className="field-label">
      {id ? <label htmlFor={id}>{field.label}</label> : <span>{field.label}</span>}
      {field.undescribed && <Badge tone="muted">Not described</Badge>}
      {field.readOnly && <Badge tone="muted">Set by the mod</Badge>}
      {field.help && <Help topic={field.label}>{field.help}</Help>}
    </span>
  );
}

/** Fields that take a line of their own. */
const isBlock = (field: ModField) => ['list', 'object', 'table', 'json'].includes(field.kind);

/** One field of the draft with its label, by its kind. */
export function SettingField({ field, file, base }: FieldProps) {
  const { draft, setValue, generation, paths } = useEditing();
  const path = [...base, ...field.path];
  const key = settingKey(file, path);
  const id = useId();
  const [problem, setProblem] = useState<string>();
  useProblem(key, problem);
  const value = valueAt(draft[file], path);
  const onChange = (next: unknown) => setValue(file, path, next);

  if (field.kind === 'object') {
    return (
      <fieldset className="mod-object">
        <legend>
          <LabelLine field={field} />
        </legend>
        <SettingFields fields={field.fields} file={file} base={path} />
      </fieldset>
    );
  }
  if (field.kind === 'table') return <TableField field={field} file={file} path={path} rows={value as unknown[]} />;
  if (field.kind === 'switch') {
    return (
      <div className="row mod-switch">
        <SwitchField field={field} value={value as boolean | number} onChange={onChange} onProblem={setProblem} />
        {field.undescribed && <Badge tone="muted">Not described</Badge>}
        {field.help && <Help topic={field.label}>{field.help}</Help>}
      </div>
    );
  }
  const width = field.kind === 'text' || field.kind === 'list' ? 'm' : field.kind === 'json' || field.kind === 'vector' ? undefined : 's';
  return (
    <div className={classes('field', width && `w-${width}`)}>
      <LabelLine id={field.kind === 'json' ? undefined : id} field={field} />
      {field.kind === 'list' ? (
        <ListField id={id} field={field} value={value as (string | number)[]} onChange={onChange} onProblem={setProblem} />
      ) : field.kind === 'json' ? (
        <div className="mod-json">
          <CodeEditor
            key={generation}
            label={field.label}
            path={paths[file] ?? 'value.json'}
            initial={JSON.stringify(value, null, 2)}
            handle={null}
            onDirty={() => {}}
            onSave={() => {}}
            onChange={(text) => {
              const read = parseJsonAs(text, value);
              setProblem('problem' in read ? read.problem : undefined);
              if ('value' in read) onChange(read.value);
            }}
          />
        </div>
      ) : (
        <ScalarInput id={id} field={field} value={value} onChange={onChange} onProblem={setProblem} />
      )}
      {problem && <span className="field-error">{problem}</span>}
    </div>
  );
}

interface TableProps {
  field: Extract<ModField, { kind: 'table' }>;
  file: string;
  path: ModPath;
  rows: unknown[];
}

/** A cell of a table, with what is wrong with it reported for the tab. */
function Cell({ column, file, rowPath, row }: { column: ModField; file: string; rowPath: ModPath; row: number }) {
  const { draft, setValue } = useEditing();
  const path = [...rowPath, ...column.path];
  const [problem, setProblem] = useState<string>();
  useProblem(settingKey(file, path), problem);
  return (
    <td>
      <ScalarInput
        field={column}
        label={`${column.label}, row ${row + 1}`}
        value={valueAt(draft[file], path)}
        onChange={(value) => setValue(file, path, value)}
        onProblem={setProblem}
      />
      {problem && <span className="field-error">{problem}</span>}
    </td>
  );
}

/** An array of objects as a table: a row each, a column each; rows are added, moved and removed. */
function TableField({ field, file, path, rows }: TableProps) {
  const { setValue } = useEditing();
  const set = (next: unknown[]) => setValue(file, path, next);
  const move = (from: number, to: number) => {
    const next = [...rows];
    next.splice(to, 0, ...next.splice(from, 1));
    set(next);
  };
  return (
    <div className="field mod-table">
      <LabelLine field={field} />
      {rows.length > 0 && (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                {field.columns.map((column) => (
                  <th key={JSON.stringify(column.path)}>
                    <LabelLine field={column} />
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((_, index) => (
                <tr key={index}>
                  {field.columns.map((column) => (
                    <Cell key={JSON.stringify(column.path)} column={column} file={file} rowPath={[...path, index]} row={index} />
                  ))}
                  <td className="actions">
                    <IconButton icon={ArrowUpIcon} label={`Move row ${index + 1} up`} disabled={index === 0} onClick={() => move(index, index - 1)} />
                    <IconButton icon={ArrowDownIcon} label={`Move row ${index + 1} down`} disabled={index === rows.length - 1} onClick={() => move(index, index + 1)} />
                    <IconButton icon={TrashIcon} label={`Remove row ${index + 1}`} onClick={() => set(rows.filter((__, other) => other !== index))} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="row">
        <Button icon={PlusIcon} onClick={() => set([...rows, newRow(field, rows)])}>
          Add row
        </Button>
        {rows.length === 0 && <span className="hint">No rows</span>}
      </div>
    </div>
  );
}

/** Whether a field goes side by side with its neighbours: a short value, not a switch or a block. */
const isShort = (field: ModField) => !isBlock(field) && field.kind !== 'switch';

/** Fields in their order, side by side while they are short, a line for each other one. */
function Laid({ fields, fileOf, base }: { fields: ModField[]; fileOf: (field: ModField) => string; base: ModPath }) {
  const runs: ModField[][] = [];
  for (const field of fields) {
    const last = runs.at(-1);
    if (isShort(field) && last && isShort(last[0]!)) last.push(field);
    else runs.push([field]);
  }
  const one = (field: ModField) => <SettingField key={JSON.stringify([fileOf(field), field.path])} field={field} file={fileOf(field)} base={base} />;
  return runs.map((run) =>
    isShort(run[0]!) ? (
      <div key={JSON.stringify([fileOf(run[0]!), run[0]!.path])} className="fields">
        {run.map(one)}
      </div>
    ) : (
      one(run[0]!)
    ),
  );
}

/**
 * The fields of a section or an object, `file` being the one of fields that name none. Fields whose
 * condition does not hold go last, folded under their reason, still editable and kept as they are.
 */
export function SettingFields({ fields, file, base = [] }: { fields: ModField[]; file: string; base?: ModPath }) {
  const { draft } = useEditing();
  const fileOf = (field: ModField) => field.file ?? file;
  const active = fields.filter((field) => conditionHolds(field.when, fileOf(field), draft));
  const inactive = fields.filter((field) => !active.includes(field));
  const reasons = [...new Set(inactive.map((field) => field.when!.reason))];
  return (
    <>
      <Laid fields={active} fileOf={fileOf} base={base} />
      {reasons.map((reason) => {
        const muted = inactive.filter((field) => field.when!.reason === reason);
        return (
          <details key={reason} className="mod-inactive">
            <summary>
              {reason} <span className="count">{muted.length}</span>
            </summary>
            <div className="stack">
              <Laid fields={muted} fileOf={fileOf} base={base} />
            </div>
          </details>
        );
      })}
    </>
  );
}
