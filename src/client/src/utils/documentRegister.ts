import type { NumberedDocumentType } from '../../../server/types.ts';
import type { NavFilter } from '../components/Sidebar.tsx';

export function documentCreateTypes(filter: NavFilter): NumberedDocumentType[] {
  if (filter === 'docs_internal_outgoing') return ['internal_outgoing'];
  if (filter === 'docs_internal_incoming') return ['internal_incoming'];
  if (filter === 'docs_internal' || filter === 'docs_decision') return ['internal_incoming', 'internal_outgoing'];
  return [filter.startsWith('docs_outgoing') ? 'outgoing' : 'incoming'];
}
