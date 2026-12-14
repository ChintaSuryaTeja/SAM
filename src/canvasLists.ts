export const listTemplates = { checklist: 'Checklist', leads: 'Lead list' } as const;
export type ListTemplate = keyof typeof listTemplates;
export const leadStatuses = ['New', 'Contacted', 'Follow-up', 'Qualified', 'Closed'] as const;
export type LeadStatus = typeof leadStatuses[number];
export const maxListRows = 50;

export type ListRow = {
  id: string;
  label: string;
  checked: boolean;
  phone: string;
  personId: string;
  date: string;
  status: LeadStatus;
  notes: string;
};

export type CanvasList = { kind: 'list'; template: ListTemplate; rows: ListRow[] };

export function emptyListRow(): ListRow {
  return {
    id: crypto.randomUUID(), label: '', checked: false, phone: '',
    personId: '', date: '', status: 'New', notes: '',
  };
}

export function newList(template: ListTemplate): CanvasList {
  return { kind: 'list', template, rows: [emptyListRow()] };
}

export function isCanvasList(value: unknown): value is CanvasList {
  const card = value as Partial<CanvasList> | undefined;
  return card?.kind === 'list' && (card.template === 'checklist' || card.template === 'leads')
    && Array.isArray(card.rows) && card.rows.length <= maxListRows && card.rows.every((row) =>
      row && typeof row.id === 'string' && typeof row.label === 'string' && typeof row.checked === 'boolean'
      && typeof row.phone === 'string' && typeof row.personId === 'string' && typeof row.date === 'string'
      && leadStatuses.includes(row.status) && typeof row.notes === 'string');
}
