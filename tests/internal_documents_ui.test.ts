import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CreateModal } from '../src/client/src/components/CreateModal.tsx';
import { DocumentStatsBar } from '../src/client/src/components/DocumentStatsBar.tsx';
import { DocumentTableView } from '../src/client/src/components/DocumentTableView.tsx';
import { NAV_GROUPS, type NavFilter } from '../src/client/src/components/Sidebar.tsx';
import { documentTypeLabel } from '../src/client/src/i18n/documentTypeLabel.ts';
import { LANGUAGES, translate, translations, type Language, type TranslationKey, type MessageParams } from '../src/client/src/i18n/index.ts';
import { buildRouteUrl, parseCurrentLocation } from '../src/client/src/services/router.ts';
import { filterItems } from '../src/client/src/utils/itemFilters.ts';
import { DOCUMENT_TYPES, type DocumentRecord } from '../src/server/types.ts';

let language: Language = 'vi';
let user = { role: 'admin', can_access_labor_contracts: true };
vi.mock('../src/client/src/context/AuthContext.tsx', () => ({ useAuth: () => ({ user }) }));
vi.mock('../src/client/src/context/LanguageContext.tsx', () => ({
  useLanguage: () => ({
    language,
    t: translations[language],
    tf: (key: TranslationKey, params?: MessageParams) => translate(language, key, params),
  }),
}));

describe('internal document forms and navigation', () => {
  it.each(LANGUAGES)('renders both forms and six localized register buttons in %s', lang => {
    user = { role: 'admin', can_access_labor_contracts: true };
    language = lang;
    const t = translations[lang];
    for (const type of ['internal_incoming', 'internal_outgoing'] as const) {
      const html = renderToStaticMarkup(createElement(CreateModal, { isOpen: true, defaultTab: type, onClose: vi.fn(), onCreated: vi.fn() }));
      const nav = html.match(/<div class="modal-tabs-nav create-tabs">(.*?)<\/div>/s)?.[1] ?? '';
      expect(nav.match(/<button\b/g)).toHaveLength(6);
      for (const label of [t.contractTab, t.laborTabLabel, t.incomingTab, t.outgoingTab, t.internalIncomingTab, t.internalOutgoingTab]) {
        expect(nav).toContain(label);
      }
      expect(nav).toContain(documentTypeLabel(t, type));
      expect(html).toContain(t.internalSenderDepartment);
      expect(html).toContain(t.internalRecipientDepartment);
      expect(html).not.toContain(t.stateAgenciesGroup);
      if (type === 'internal_incoming') {
        expect(html).toContain(t.createInternalIncomingTitle);
        expect(html).toContain('id="internal-incoming-signer"');
        expect(html).toContain(t.deadlineFormLabel);
      } else {
        expect(html).toContain(t.createInternalOutgoingTitle);
        expect(html).toContain('id="internal-outgoing-due"');
        expect(html).toContain('id="internal-outgoing-directive"');
        expect(html).toContain(t.replyToInternalIncoming);
        expect(html).not.toContain(t.sendMethodLabel);
      }
    }
  });

  it('prefills the issue and reception dates with today in Vietnam after local midnight', () => {
    user = { role: 'admin', can_access_labor_contracts: true };
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-11-27T17:01:00Z'));
      for (const type of ['internal_incoming', 'internal_outgoing'] as const) {
        const html = renderToStaticMarkup(createElement(CreateModal, {
          isOpen: true, defaultTab: type, onClose: vi.fn(), onCreated: vi.fn(),
        }));
        expect(html.match(/value="2026-11-28"/g)).toHaveLength(type === 'internal_incoming' ? 2 : 1);
        expect(html).not.toContain('value="2026-11-27"');
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('restricts an internal creation deep link to the registers a user may create in', () => {
    language = 'vi';
    const render = () => renderToStaticMarkup(createElement(CreateModal, {
      isOpen: true, defaultTab: 'internal_incoming', onClose: vi.fn(), onCreated: vi.fn(),
    }));
    user = { role: 'user', can_access_labor_contracts: false };
    expect(render()).toBe('');
    user = { role: 'user', can_access_labor_contracts: true };
    const laborOnly = render();
    const laborHeading = renderToStaticMarkup(createElement('h2', { className: 'modal-title' }, translations.vi.createLaborTitle));
    expect(laborOnly).toContain(laborHeading);
    expect(laborOnly).not.toContain(translations.vi.internalIncomingTab);
    expect(laborOnly).not.toContain(translations.vi.internalOutgoingTab);
  });

  it.each([
    ['/documents/internal', 'docs_internal', ['internalIncomingTab', 'internalOutgoingTab'], [12, 7]],
    ['/documents/internal/incoming', 'docs_internal_incoming', ['internalIncomingTab'], [12]],
    ['/documents/internal/outgoing', 'docs_internal_outgoing', ['internalOutgoingTab'], [7]],
  ] as const)('shows the create actions and counts for %s', (url, filter, labelKeys, counts) => {
    language = 'vi';
    user = { role: 'admin', can_access_labor_contracts: true };
    const { currentFilter, viewMode } = parseCurrentLocation(url);
    expect(viewMode).toBe('doc_table');
    expect(currentFilter).toBe(filter);
    expect(buildRouteUrl({ viewMode, currentFilter })).toBe(url);
    const sidebar = NAV_GROUPS.find(group => group.id === 'internal')!;
    expect(sidebar.items.some(item => item.filter === currentFilter)).toBe(true);

    const folderCounts = new Map<NavFilter, number>([
      ['docs_internal', 20], ['docs_internal_incoming', 12], ['docs_internal_outgoing', 7],
    ]);
    const table = renderToStaticMarkup(createElement(DocumentTableView, {
      currentFilter, documents: [], stats: null,
      countFor: key => folderCounts.get(key) ?? 0, onSelectFilter: vi.fn(),
      onOpenCreate: vi.fn(), onDeleteDocument: vi.fn(), onSelectDocument: vi.fn(),
    }));
    const buttons = [...table.matchAll(/<button\b([^>]*)>(.*?)<\/button>/gs)];
    const actionLabels = buttons.flatMap(([, attrs, content]) => {
      const text = content.replace(/<[^>]+>/g, '');
      if (attrs.includes('kt-tool kt-btn--primary') && !attrs.includes('aria-expanded')) {
        return [attrs.match(/aria-label="([^"]+)"/)![1]];
      }
      return [translations.vi.internalIncomingTab, translations.vi.internalOutgoingTab].includes(text) ? [text] : [];
    });
    expect(actionLabels).toEqual(labelKeys.map(key => translations.vi[key]));
    const folders = buttons.filter(([, attrs]) => attrs.includes('aria-label') && attrs.includes(' · '));
    expect(folders).toHaveLength(3);
    const active = folders.find(([, attrs]) => attrs.includes('aria-current="page"'));
    expect(active?.[1]).toContain(`aria-label="${filter === 'docs_internal' ? translations.vi.internalFolderAll : translations.vi[labelKeys[0]]} · ${folderCounts.get(filter)}"`);
    labelKeys.forEach((key, i) => expect(folders.some(([, attrs]) =>
      attrs.includes(`aria-label="${translations.vi[key]} · ${counts[i]}"`))).toBe(true));
    expect(table).not.toMatch(/class="(?:[^"]*\s)?(?:stat-card|kt-stat)(?:\s|")/);
  });

  it('keeps the eight statistics and the on-time rate available from the register menu', () => {
    const stats = renderToStaticMarkup(createElement(DocumentStatsBar, {
      compact: true, currentFilter: 'docs_incoming', onSelectFilter: vi.fn(),
      stats: { onTimeRate: 78, incomingCompleted: 9 },
    }));
    expect(stats.match(/<button\b/g)).toHaveLength(8);
    expect(stats).toContain('78%');
    expect(stats).toContain(`9 ${translations.vi.completedStatSuffix}`);
  });

  it.each([
    ['docs_incoming', 'incoming', 'docIncomingNumberCol'],
    ['docs_outgoing', 'outgoing', 'docOutgoingNumberCol'],
    ['docs_internal', 'internal_incoming', 'docNumberCol'],
    ['docs_all', 'incoming', 'docNumberCol'],
  ] as const)('puts the row index before the number and title on mobile in %s', (currentFilter, doc_type, numberLabel) => {
    language = 'vi';
    const doc = { id: 'one', document_number: 'CV-001', title: 'Test', doc_type } as DocumentRecord;
    const html = renderToStaticMarkup(createElement(DocumentTableView, {
      currentFilter, documents: [doc], stats: null, countFor: () => 1, onSelectFilter: vi.fn(),
      onOpenCreate: vi.fn(), onDeleteDocument: vi.fn(), onSelectDocument: vi.fn(),
    }));
    // CSS promotes these cells as one group, preserving their DOM order within each row.
    const styles = readFileSync(new URL('../src/client/styles/theme-kim-tho.css', import.meta.url), 'utf8');
    const mobile = styles.split('@media (max-width: 720px)')[1];
    expect(mobile).toMatch(/:is\(\.register-index, \.register-number, \.register-title\)\s*\{\s*order: -1;/);
    const leadingCells = [...html.matchAll(/<t[hd] class="register-(?:index|number|title)"[^>]*>(.*?)<\/t[hd]>/gs)]
      .map(match => match[1].replace(/<[^>]+>/g, ''));
    expect(leadingCells).toEqual([
      translations.vi.stt, translations.vi[numberLabel], translations.vi.docTitleCol,
      '1', doc.document_number, doc.title,
    ]);
  });

  it('keeps legacy and directional registers reachable in combined, exact and archived lists', () => {
    const documents = DOCUMENT_TYPES.map(doc_type => ({ doc_type, id: doc_type, status: 'Lưu trữ' }) as DocumentRecord);
    const list = (filter: NavFilter) => filterItems(filter, documents, [], translations.vi).items.map(item => item.data.id);
    expect(list('docs_internal').sort()).toEqual(['decision', 'internal', 'internal_incoming', 'internal_outgoing']);
    expect(list('docs_incoming')).toEqual(['incoming']);
    expect(list('docs_outgoing')).toEqual(['outgoing']);
    expect(list('archive').sort()).toEqual(['incoming', 'internal_incoming', 'internal_outgoing', 'outgoing']);
    const group = NAV_GROUPS.find(g => g.id === 'internal')!;
    for (const direction of ['incoming', 'outgoing'] as const) {
      const filter = `docs_internal_${direction}` as const;
      expect(list(filter)).toEqual([`internal_${direction}`]);
      expect(group.items.find(i => i.filter === filter)).toBeDefined();
      const url = buildRouteUrl({ viewMode: 'split', currentFilter: filter });
      expect(parseCurrentLocation(url).currentFilter).toBe(filter);
    }
  });
});
