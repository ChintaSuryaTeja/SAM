import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { emptyListRow, leadStatuses, listTemplates, maxListRows, type CanvasList, type ListRow } from './canvasLists';
import type { Member } from './WorkspaceSession';

type Column = Exclude<keyof ListRow, 'id'>;
type Sort = { column: Column; direction: 'ascending' | 'descending' };
type Props = {
  card: CanvasList;
  members: readonly Member[];
  readOnly?: boolean;
  onChange: (update: (current: CanvasList) => CanvasList) => void;
};
const checklistColumns: [Column, string][] = [
  ['checked', 'Done'], ['label', 'Task'], ['personId', 'Assignee'], ['date', 'Due date'], ['notes', 'Notes'],
];
const leadColumns: [Column, string][] = [
  ['label', 'Name'], ['phone', 'Phone'], ['personId', 'Owner'], ['date', 'Follow-up'],
  ['status', 'Status'], ['notes', 'Notes'],
];

function PhoneCell({ value, label, readOnly, change }: {
  value: string; label: string; readOnly?: boolean; change: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (document.activeElement !== input.current) {
      setDraft(value);
      setInvalid(false);
    }
  }, [value]);

  function commit(text: string) {
    if (readOnly) return;
    const compact = text.replace(/[\s().-]/g, '');
    if (text.trim() && !/^\+[1-9][0-9]{6,14}$/.test(compact)) {
      setInvalid(true);
      return;
    }
    const next = text.trim() ? compact : '';
    setDraft(next);
    setInvalid(false);
    if (next !== value) change(next);
  }

  return <>
    <input ref={input} className="list-cell" aria-label={label} type="tel" autoComplete="off" maxLength={32}
      placeholder="+ country code" readOnly={readOnly} value={draft} aria-invalid={invalid || undefined}
      onChange={(event) => { setDraft(event.target.value); setInvalid(false); }}
      onBlur={(event) => commit(event.currentTarget.value)} onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }} />
    {invalid && <span role="alert" className="list-cell-error">Include + and country code.</span>}
  </>;
}

export function CanvasListCard({ card, members, readOnly, onChange }: Props) {
  const [sort, setSort] = useState<Sort>();
  const [filter, setFilter] = useState('');
  const [stateFilter, setStateFilter] = useState('');
  const table = useRef<HTMLDivElement>(null);
  const newRow = useRef<string>();
  const checklist = card.template === 'checklist';
  const title = listTemplates[card.template];
  const columns = checklist ? checklistColumns : leadColumns;
  const roster = new Map(members.map((member) => [member.id, member]));
  const query = filter.trim().toLocaleLowerCase();
  const manual = !sort && !query && !stateFilter;

  function display(row: ListRow, column: Column): string {
    if (column === 'personId') return roster.get(row.personId)?.display_name ?? (row.personId ? 'Former founder' : '');
    if (column === 'checked') return row.checked ? 'Done' : 'Open';
    return row[column];
  }

  const visible = card.rows.map((row, index) => ({ row, index })).filter(({ row }) =>
    (!stateFilter || display(row, checklist ? 'checked' : 'status') === stateFilter)
    && (!query || columns.some(([column]) => display(row, column).toLocaleLowerCase().includes(query))));
  if (sort) {
    visible.sort((a, b) => display(a.row, sort.column).localeCompare(display(b.row, sort.column), undefined, { numeric: true })
      * (sort.direction === 'ascending' ? 1 : -1) || a.index - b.index);
  }

  useEffect(() => {
    const focus = newRow.current && table.current?.querySelector<HTMLInputElement>(
      `[data-row-id="${newRow.current}"] input[data-list-label]`,
    );
    if (focus) {
      focus.focus();
      newRow.current = undefined;
    }
  }, [card.rows]);

  function changeRow(id: string, values: Partial<ListRow>) {
    if (readOnly) return;
    onChange((current) => ({ ...current, rows: current.rows.map((row) => row.id === id ? { ...row, ...values } : row) }));
  }

  function moveRow(id: string, step: number) {
    onChange((current) => {
      const index = current.rows.findIndex((row) => row.id === id);
      const destination = index + step;
      if (index < 0 || destination < 0 || destination >= current.rows.length) return current;
      const rows = [...current.rows];
      const [row] = rows.splice(index, 1);
      rows.splice(destination, 0, row);
      return { ...current, rows };
    });
  }

  function toggleSort(column: Column) {
    setSort((current) => current?.column !== column ? { column, direction: 'ascending' }
      : current.direction === 'ascending' ? { column, direction: 'descending' } : undefined);
  }

  function renderCell(row: ListRow, column: Column, label: string) {
    const value = row[column];
    const change = (next: string) => changeRow(row.id, { [column]: next });
    if (column === 'checked') return <input type="checkbox" aria-label={label} checked={row.checked} disabled={readOnly}
      onChange={(event) => changeRow(row.id, { checked: event.target.checked })} />;
    if (column === 'phone') return <PhoneCell value={row.phone} label={label} change={change} readOnly={readOnly} />;
    if (column === 'personId') {
      const member = roster.get(row.personId);
      return <div className="list-person">
        {member && <span className="list-avatar" aria-hidden="true"
          style={{ '--list-avatar-color': member.avatar_color } as CSSProperties}>
          {member.display_name.trim().split(/\s+/).slice(0, 2).map((part) => part.charAt(0)).join('')}
        </span>}
        <select className="list-cell" aria-label={label} disabled={readOnly} value={row.personId}
          onChange={(event) => change(event.target.value)}>
          <option value="">Unassigned</option>
          {row.personId && !member && <option value={row.personId}>Former founder</option>}
          {members.map((person) => <option key={person.id} value={person.id}>{person.display_name}</option>)}
        </select>
      </div>;
    }
    if (column === 'status') return <select className="list-cell list-status" aria-label={label}
      data-status={row.status} disabled={readOnly} value={row.status} onChange={(event) => change(event.target.value)}>
      {leadStatuses.map((status) => <option key={status} value={status}>{status}</option>)}
    </select>;
    return <input className="list-cell" aria-label={label} type={column === 'date' ? 'date' : 'text'}
      maxLength={column === 'notes' ? 240 : 120} max={column === 'date' ? '9999-12-31' : undefined}
      data-list-label={column === 'label' || undefined} readOnly={readOnly} value={String(value)}
      onChange={(event) => {
        const next = event.target.value;
        if (column !== 'date' || !next || (next.length === 10 && event.target.validity.valid)) change(next);
      }} />;
  }

  return <>
    <div className="list-heading">
      <h3>{title}</h3>
      <input className="list-filter" type="search" aria-label={`Filter ${title.toLowerCase()} rows`}
        placeholder="Filter rows" value={filter} onChange={(event) => setFilter(event.target.value)} />
      <select className="list-filter" aria-label={checklist ? 'Filter by completion' : 'Filter by status'}
        value={stateFilter} onChange={(event) => setStateFilter(event.target.value)}>
        <option value="">All rows</option>
        {(checklist ? ['Open', 'Done'] : leadStatuses).map((state) => <option key={state}>{state}</option>)}
      </select>
    </div>
    <div className="list-scroll" ref={table} onWheel={(event) => event.stopPropagation()}>
      <table className="canvas-list-table" aria-label={title}>
        <thead><tr>
          {columns.map(([column, label]) => <th key={column} scope="col" data-column={column}
            aria-sort={sort?.column === column ? sort.direction : undefined}>
            <button type="button" onClick={() => toggleSort(column)}>
              {label}{sort?.column === column && <span aria-hidden="true">{sort.direction === 'ascending' ? ' ↑' : ' ↓'}</span>}
            </button>
          </th>)}
          {!readOnly && <th scope="col" className="list-row-actions">Row actions</th>}
        </tr></thead>
        <tbody>
          {visible.map(({ row, index }) => <tr key={row.id} data-row-id={row.id}>
            {columns.map(([column, label]) => <td key={column} data-column={column}>
              {renderCell(row, column, `${label}, row ${index + 1}`)}
            </td>)}
            {!readOnly && <td className="list-row-actions">
              <button type="button" aria-label={`Move row ${index + 1} up`} title="Move up"
                disabled={!manual || index === 0} onClick={() => moveRow(row.id, -1)}>↑</button>
              <button type="button" aria-label={`Move row ${index + 1} down`} title="Move down"
                disabled={!manual || index === card.rows.length - 1} onClick={() => moveRow(row.id, 1)}>↓</button>
              <button type="button" aria-label={`Delete row ${index + 1}`} title="Delete row"
                onClick={() => onChange((current) => ({ ...current, rows: current.rows.filter(({ id }) => id !== row.id) }))}>×</button>
            </td>}
          </tr>)}
          {!visible.length && <tr><td className="list-empty" colSpan={columns.length + (readOnly ? 0 : 1)}>
            {card.rows.length ? 'No matching rows.' : 'No rows yet.'}
          </td></tr>}
        </tbody>
      </table>
    </div>
    <div className="list-footer">
      {!readOnly && <button type="button" className="list-add-row" disabled={card.rows.length >= maxListRows}
        onClick={() => {
          const row = emptyListRow();
          newRow.current = row.id;
          setFilter('');
          setStateFilter('');
          setSort(undefined);
          onChange((current) => current.rows.length < maxListRows ? { ...current, rows: [...current.rows, row] } : current);
        }}>+ Add row</button>}
      <span>{query || stateFilter ? `${visible.length} of ` : ''}{card.rows.length} {card.rows.length === 1 ? 'row' : 'rows'}
        {card.rows.length === maxListRows ? ' · limit reached' : ''}</span>
    </div>
  </>;
}
