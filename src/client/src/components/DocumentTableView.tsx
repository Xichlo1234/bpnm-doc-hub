import { documentCreateTypes } from '../utils/documentRegister.ts';
import React, { useState, useMemo, useEffect } from 'react';
import { isInternalDocument, type DocumentRecord, type NumberedDocumentType } from '../../../server/types.ts';
import { workflowKind } from '../../../server/utils/workflow.ts';
import { matchesDocumentFilter } from '../utils/itemFilters.ts';
import { documentTypeLabel } from '../i18n/documentTypeLabel.ts';
import {
  Search,
  BookOpen,
  ChevronDown,
  Ellipsis,
  X,
  Filter,
  FileSpreadsheet,
  Plus,
  Eye,
  Trash2,
  FileText,
  AlertCircle,
  ExternalLink,
  Upload,
} from 'lucide-react';
import { normalizeVietnamese } from '../utils/text.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useLanguage } from '../context/LanguageContext.tsx';
import { documentDeadlineLabel, statusLabel, urgencyLabel, URGENCY_KEYS } from '../i18n/index.ts';
import { documentExcelColumns, documentExcelFileName, exportToExcel } from '../utils/excelHelper.ts';
import { ExcelManagerModal } from './ExcelManagerModal.tsx';
import { api, type ImportCommitOptions } from '../services/api.ts';
import { extractYear } from './ContractTableView.tsx';
import { NAV_GROUPS, type NavFilter } from './Sidebar.tsx';
import { DocumentStatsBar, type DocumentStatsBarProps } from './DocumentStatsBar.tsx';
import { RegisterMenu } from './RegisterMenu.tsx';

interface DocumentTableViewProps {
  documents: DocumentRecord[];
  currentFilter: NavFilter;
  stats: DocumentStatsBarProps['stats'];
  countFor: (filter: NavFilter) => number;
  onSelectFilter: (filter: NavFilter) => void;
  onSelectDocument: (doc: DocumentRecord) => void;
  onOpenCreate: (defaultDocType?: NumberedDocumentType) => void;
  onDeleteDocument: (doc: DocumentRecord) => void;
  onRefreshDocuments?: () => void;
}

export const DocumentTableView: React.FC<DocumentTableViewProps> = ({
  documents,
  currentFilter,
  stats,
  countFor,
  onSelectFilter,
  onSelectDocument,
  onOpenCreate,
  onDeleteDocument,
  onRefreshDocuments,
}) => {
  const subTab = currentFilter.startsWith('docs_outgoing') ? 'outgoing'
    : currentFilter.startsWith('docs_internal') || currentFilter === 'docs_decision' ? 'internal'
    : currentFilter === 'docs_all' ? 'search' : 'incoming';
  const { user } = useAuth();
  const { t } = useLanguage();
  const isAdmin = user?.role === 'admin';
  const [isExcelModalOpen, setIsExcelModalOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterDepartment, setFilterDepartment] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const [filterUrgency, setFilterUrgency] = useState('all');
  const [filterYear, setFilterYear] = useState('all');

  useEffect(() => {
    setFilterStatus('all');
  }, [currentFilter]);

  // Extract unique filter options
  const departments = useMemo(() => {
    const set = new Set<string>();
    documents.forEach(d => {
      if (d.department) set.add(d.department);
    });
    return Array.from(set).sort();
  }, [documents]);

  const statuses = useMemo(() => {
    const set = new Set<string>();
    documents.forEach(d => {
      if (d.status) set.add(d.status);
    });
    return Array.from(set).sort();
  }, [documents]);

  const yearsList = useMemo(() => {
    const set = new Set<string>();
    documents.forEach(d => {
      const y = extractYear(d.issue_date) || extractYear(d.received_date) || extractYear(d.document_number);
      if (y) set.add(y);
    });
    return Array.from(set).sort().reverse();
  }, [documents]);

  // Filtered documents strictly separated by document category & sidebar/KPI sub-filter
  const filteredDocs = useMemo(() => {
    return documents.filter(d => {
      // Tab filter: Strictly isolate incoming, outgoing, and internal/decisions
      if (subTab === 'incoming' && d.doc_type !== 'incoming') return false;
      if (subTab === 'outgoing' && d.doc_type !== 'outgoing') return false;
      if (subTab === 'internal' && !isInternalDocument(d.doc_type)) return false;

      // Apply Left Sidebar / KPI Summary Bar sub-filters
      if (currentFilter && !matchesDocumentFilter(currentFilter, d)) return false;

      // Department filter
      if (filterDepartment !== 'all' && d.department !== filterDepartment) return false;

      // Status filter
      if (filterStatus !== 'all') {
        if (filterStatus === 'overdue' && d.deadline_status?.level !== 'overdue') return false;
        if (filterStatus === 'urgent' && d.deadline_status?.level !== 'urgent') return false;
        if (filterStatus === 'completed' && !d.deadline_status?.level.startsWith('completed')) return false;
        if (filterStatus !== 'overdue' && filterStatus !== 'urgent' && filterStatus !== 'completed' && d.status !== filterStatus) return false;
      }

      // Urgency level filter
      if (filterUrgency !== 'all' && d.urgency_level !== filterUrgency) return false;

      // Year filter
      if (filterYear !== 'all') {
        const year = extractYear(d.issue_date) || extractYear(d.received_date) || extractYear(d.document_number);
        if (year !== filterYear) return false;
      }

      // Search keyword filter
      if (searchTerm.trim()) {
        const qNorm = normalizeVietnamese(searchTerm.trim());
        const matchNum = normalizeVietnamese(d.document_number).includes(qNorm);
        const matchOrig = normalizeVietnamese(d.original_doc_number || '').includes(qNorm);
        const matchTitle = normalizeVietnamese(d.title).includes(qNorm);
        const matchIssuer = normalizeVietnamese(d.issuer || '').includes(qNorm);
        const matchRecipient = normalizeVietnamese(d.recipient || '').includes(qNorm);
        const matchHandler = normalizeVietnamese(d.handler || '').includes(qNorm);
        const matchSigner = normalizeVietnamese(d.signer || '').includes(qNorm);
        const matchDirective = normalizeVietnamese(d.directive || '').includes(qNorm);
        const matchLinked = normalizeVietnamese(d.linked_doc_number || '').includes(qNorm);
        const matchSummary = normalizeVietnamese(d.summary || '').includes(qNorm);
        const matchStorage = normalizeVietnamese(d.storage_location || '').includes(qNorm);
        if (
          !matchNum &&
          !matchOrig &&
          !matchTitle &&
          !matchIssuer &&
          !matchRecipient &&
          !matchHandler &&
          !matchSigner &&
          !matchDirective &&
          !matchLinked &&
          !matchSummary &&
          !matchStorage
        ) {
          return false;
        }
      }

      return true;
    });
  }, [documents, subTab, currentFilter, filterDepartment, filterStatus, filterUrgency, filterYear, searchTerm]);

  // Export to Excel-compatible CSV with UTF-8 BOM
  // i18n-data: exported file columns stay Vietnamese so the file format doesn't depend on the UI language.
  const handleExportCSV = () => {
    let headers: string[] = [];
    let rows: string[][] = [];

    if (subTab === 'incoming') {
      headers = [
        'STT',
        'Số đến',
        'Ngày đến',
        'Số / Ký hiệu gốc',
        'Ngày ban hành gốc',
        'Cơ quan gửi',
        'Loại VB',
        'Trích yếu nội dung',
        'Độ khẩn',
        'Độ mật',
        'Bộ phận xử lý',
        'Người xử lý',
        'Hạn xử lý',
        'Ngày hoàn thành',
        'Phúc đáp bằng CV đi số',
        'Trạng thái',
        'Ý kiến chỉ đạo',
        'Nơi lưu bản gốc',
      ];
      rows = filteredDocs.map((d, idx) => [
        String(idx + 1),
        d.document_number,
        d.received_date || '',
        d.original_doc_number || '',
        d.issue_date || '',
        d.issuer || '',
        d.doc_category || d.doc_type,
        `"${(d.title || '').replace(/"/g, '""')}"`,
        d.urgency_level || 'Thường',
        d.security_level || 'Thường',
        d.department || '',
        d.handler || '',
        d.due_date || '',
        d.completed_date || '',
        d.linked_doc_number || '',
        d.deadline_status?.label || d.status || '',
        `"${(d.directive || '').replace(/"/g, '""')}"`,
        d.storage_location || '',
      ]);
    } else if (subTab === 'outgoing') {
      headers = [
        'STT',
        'Số đi',
        'Ngày ban hành',
        'Loại VB',
        'Bộ phận soạn',
        'Người soạn',
        'Người ký',
        'Trích yếu nội dung',
        'Nơi nhận',
        'Độ khẩn',
        'Độ mật',
        'Phúc đáp CV đến số',
        'Hình thức gửi',
        'Trạng thái',
        'Nơi lưu bản gốc',
      ];
      rows = filteredDocs.map((d, idx) => [
        String(idx + 1),
        d.document_number,
        d.issue_date || '',
        d.doc_category || d.doc_type,
        d.department || '',
        d.handler || '',
        d.signer || '',
        `"${(d.title || '').replace(/"/g, '""')}"`,
        d.recipient || d.issuer || '',
        d.urgency_level || 'Thường',
        d.security_level || 'Thường',
        d.linked_doc_number || '',
        d.send_method || '',
        d.deadline_status?.label || d.status || '',
        d.storage_location || '',
      ]);
    } else {
      headers = [
        'STT',
        'Phân loại',
        'Số hiệu VB',
        'Số gốc / Liên kết',
        'Ngày VB',
        'Loại VB',
        'Trích yếu nội dung',
        'Cơ quan gửi / Nơi nhận',
        'Bộ phận',
        'Người phụ trách',
        'Độ khẩn',
        'Trạng thái',
        'Nơi lưu bản gốc',
      ];
      rows = filteredDocs.map((d, idx) => [
        String(idx + 1),
        documentTypeLabel(t, d.doc_type),
        d.document_number,
        d.original_doc_number || d.linked_doc_number || '',
        d.received_date || d.issue_date || '',
        d.doc_category || d.doc_type,
        `"${(d.title || '').replace(/"/g, '""')}"`,
        workflowKind(d.doc_type) === 'outgoing' ? (d.recipient || d.issuer || '') : (d.issuer || ''),
        d.department || '',
        workflowKind(d.doc_type) === 'outgoing' ? (d.signer || d.handler || '') : (d.handler || ''),
        d.urgency_level || 'Thường',
        d.deadline_status?.label || d.status || '',
        d.storage_location || '',
      ]);
    }

    const csvContent =
      '\uFEFF' +
      [headers.join(','), ...rows.map(r => r.join(','))].join('\r\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute(
      'download',
      `So_Quan_ly_Cong_van_${subTab === 'incoming' ? 'Den' : subTab === 'outgoing' ? 'Di' : subTab === 'internal' ? 'Noi_Bo' : 'Tra_Cuu'}_${new Date().toISOString().slice(0, 10)}.csv`
    );
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // i18n-data: exported file columns stay Vietnamese so the file format doesn't depend on the UI language.
  const handleExportExcel = () => {
    exportToExcel(
      filteredDocs,
      documentExcelColumns,
      documentExcelFileName(subTab, currentFilter),
      'Documents'
    );
  };

  const handleBulkImportConfirm = async (parsedData: any[], options?: ImportCommitOptions) => {
    const res = await api.bulkImportDocuments(parsedData, options);
    return res;
  };

  const getStatusBadge = (d: DocumentRecord) => {
    const ds = d.deadline_status;
    if (!ds) {
      return <span className="status-badge gray">{statusLabel(t, d.status) || t.unassigned}</span>;
    }
    return (
      <span className={`status-badge ${ds.badgeType}`}>
        {ds.level === 'overdue' && <AlertCircle size={12} style={{ marginRight: 3, verticalAlign: -1 }} />}
        {documentDeadlineLabel(t, ds)}
      </span>
    );
  };

  const renderUrgency = (level?: string | null) => {
    if (level === 'Thượng khẩn' || level === 'Hỏa tốc') {
      return <span style={{ color: 'var(--urgent-text)', fontWeight: 600 }}>{urgencyLabel(t, level)}</span>;
    }
    if (level === 'Khẩn') {
      return <span style={{ color: 'var(--warning-dot)', fontWeight: 600 }}>{urgencyLabel(t, level)}</span>;
    }
    return <span style={{ color: 'var(--text-secondary)' }}>{urgencyLabel(t, level) || t.urgencyNormal}</span>;
  };

  const renderDueDate = (doc: DocumentRecord) => {
    if (!doc.due_date) return <span style={{ color: 'var(--text-muted)' }}>—</span>;
    const isOverdue = doc.deadline_status?.level === 'overdue';
    return (
      <span style={{ color: isOverdue ? 'var(--urgent-text)' : 'inherit', fontWeight: isOverdue ? 600 : 400 }}>
        {doc.due_date}
      </span>
    );
  };

  const renderLinkedDoc = (linked?: string | null) => {
    if (!linked) return <span style={{ color: 'var(--text-muted)' }}>—</span>;
    return (
      <span
        className="mono-code"
        style={{ color: 'var(--accent-primary)', display: 'inline-flex', alignItems: 'center', gap: 3 }}
        title={t.linkedDocumentLabel}
      >
        {linked} <ExternalLink size={10} />
      </span>
    );
  };

  const renderDirective = (directive?: string | null) => {
    if (!directive) return <span style={{ color: 'var(--text-muted)' }}>—</span>;
    return (
      <span title={directive} style={{ color: 'var(--accent-primary)', fontStyle: 'italic', fontSize: 12 }}>
        "{directive}"
      </span>
    );
  };

  const activeFolder = currentFilter === 'docs_decision' ? 'docs_internal' : currentFilter;
  const createTypes = documentCreateTypes(currentFilter);
  const createLabels = {
    incoming: t.createIncomingBtn,
    outgoing: t.createOutgoingBtn,
    internal_incoming: t.internalIncomingTab,
    internal_outgoing: t.internalOutgoingTab,
  };

  const filterCount = [filterDepartment, filterStatus, filterUrgency, filterYear].filter(value => value !== 'all').length;
  const bookTitle = { incoming: t.tabIncomingDocs, outgoing: t.tabOutgoingDocs, internal: t.tabInternalDocs, search: t.tabSearchAll }[subTab];
  const folders = NAV_GROUPS.find(group => group.id === subTab)?.items ?? [];
  const internalTabs = [
    { filter: 'docs_internal', label: t.registerAll, title: t.internalFolderAll },
    { filter: 'docs_internal_incoming', label: t.registerIncoming, title: t.internalIncomingTab },
    { filter: 'docs_internal_outgoing', label: t.registerOutgoing, title: t.internalOutgoingTab },
  ] as const;

  return (
    <div className="table-view-container document-register">
      <div className="register-toolbar kt-toolbar">
        <div className="register-context">
          <h1><BookOpen size={17} aria-hidden="true" />{bookTitle}</h1>
          {subTab === 'internal' ? (
            <nav className="kt-tabs" aria-label={t.internalDocsDecisions}>
              {internalTabs.map(folder => (
                <button type="button" className="kt-tab" key={folder.filter} title={folder.title}
                  aria-label={`${folder.title} · ${countFor(folder.filter)}`}
                  aria-current={activeFolder === folder.filter ? 'page' : undefined}
                  onClick={() => onSelectFilter(folder.filter)}>
                  {folder.label}<span className="kt-count">{countFor(folder.filter)}</span>
                </button>
              ))}
            </nav>
          ) : folders.length ? (
            <select className="kt-folder-select" aria-label={bookTitle} value={currentFilter}
              onChange={event => onSelectFilter(event.target.value as NavFilter)}>
              {folders.map(folder => <option key={folder.filter} value={folder.filter}>{t[folder.label]} · {countFor(folder.filter)}</option>)}
            </select>
          ) : <span className="kt-count">{documents.length}</span>}
        </div>
        <div className="register-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" value={searchTerm} aria-label={t.searchDocPlaceholder} placeholder={t.registerSearch}
            onChange={event => setSearchTerm(event.target.value)} />
          {searchTerm && <button type="button" className="kt-tool-clear" aria-label={t.clearSearchBtn} onClick={() => setSearchTerm('')}><X size={14} /></button>}
        </div>
        <RegisterMenu variant="filter" label={filterCount ? `${t.filter} (${filterCount})` : t.filter}
          trigger={<><Filter size={15} /><span>{t.filter}</span>{filterCount > 0 && <span className="kt-count">{filterCount}</span>}</>}>
          <div className="register-filter-heading"><strong>{t.filter}</strong><button type="button" className="kt-tool-clear" aria-label={t.close}><X size={16} /></button></div>
          <div className="register-filter-fields">
            <label>{t.departmentCol}
              <select value={filterDepartment} onChange={e => setFilterDepartment(e.target.value)}>
                <option value="all">{t.allDepartments}</option>
                {departments.map(d => <option key={d} value={d}>{d}</option>)}
              </select>
            </label>
            <label>{t.docStatusCol}
              <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)}>
                <option value="all">{t.allStatusesOption}</option>
                <option value="overdue">{t.overdueStatusOption}</option>
                <option value="urgent">{t.expiringStatusOption}</option>
                <option value="completed">{t.completedStatusOption}</option>
                {statuses.map(s => <option key={s} value={s}>{statusLabel(t, s)}</option>)}
              </select>
            </label>
            <label>{t.docUrgencyCol}
              <select value={filterUrgency} onChange={e => setFilterUrgency(e.target.value)}>
                <option value="all">{t.allUrgencyOption}</option>
                {Object.entries(URGENCY_KEYS).map(([value, key]) => <option key={value} value={value}>{t[key]}</option>)}
              </select>
            </label>
            <label>{t.yearFormat}
              <select value={filterYear} onChange={e => setFilterYear(e.target.value)}>
                <option value="all">{t.allYearsOption}</option>
                {yearsList.map(y => <option key={y} value={y}>{t.yearFormat} {y}</option>)}
              </select>
            </label>
          </div>
          <button type="button" className="kt-menu-clear" disabled={!filterCount} onClick={() => {
            setFilterDepartment('all');
            setFilterStatus('all');
            setFilterUrgency('all');
            setFilterYear('all');
          }}>{t.registerClearFilters}</button>
        </RegisterMenu>
        {isAdmin && (createTypes.length === 1 ? (
          <button type="button" className="kt-tool kt-btn--primary" aria-label={createLabels[createTypes[0]]}
            title={createLabels[createTypes[0]]} onClick={() => onOpenCreate(createTypes[0])}>
            <Plus size={15} />{t.registerAdd}
          </button>
        ) : (
          <RegisterMenu variant="create" label={t.addNew} trigger={<><Plus size={15} />{t.registerAdd}<ChevronDown size={12} /></>}>
            {createTypes.map(type => <button type="button" key={type} onClick={() => onOpenCreate(type)}>{createLabels[type]}</button>)}
          </RegisterMenu>
        ))}
        <RegisterMenu label={t.actionsHeader} trigger={<Ellipsis size={18} />}>
          <button type="button" onClick={handleExportExcel}><FileSpreadsheet size={16} />{t.exportExcel} ({filteredDocs.length})</button>
          {isAdmin && <button type="button" onClick={() => setIsExcelModalOpen(true)}><Upload size={16} />{t.importExcel}</button>}
          {subTab !== 'internal' && stats && <DocumentStatsBar compact stats={stats} currentFilter={currentFilter} onSelectFilter={onSelectFilter} />}
        </RegisterMenu>
      </div>

      {/* Main Excel Spreadsheet Table */}
      <div className="table-scroll-container">
        {subTab === 'incoming' && (
          /* SỔ CÔNG VĂN ĐẾN: Exactly 17 columns in thead and tbody */
          <table className="excel-table">
            <thead>
              <tr>
                <th className="register-index" style={{ width: 48, textAlign: 'center' }}>{t.stt}</th>
                <th className="register-number" style={{ width: 125 }}>{t.docIncomingNumberCol}</th>
                <th style={{ width: 95 }}>{t.docIncomingDateCol}</th>
                <th style={{ width: 140 }}>{t.docOriginalNumberCol}</th>
                <th style={{ width: 100 }}>{t.docOriginalDateCol}</th>
                <th style={{ width: 180 }}>{t.docIssuerCol}</th>
                <th style={{ width: 105 }}>{t.docTypeCol}</th>
                <th className="register-title" style={{ minWidth: 260 }}>{t.docTitleCol}</th>
                <th style={{ width: 90 }}>{t.docUrgencyCol}</th>
                <th style={{ width: 135 }}>{t.docHandlerDeptCol}</th>
                <th style={{ width: 125 }}>{t.docHandlerCol}</th>
                <th style={{ width: 95 }}>{t.docDueDateCol}</th>
                <th style={{ width: 140 }}>{t.docStatusCol}</th>
                <th style={{ width: 125 }}>{t.docReplyNumberCol}</th>
                <th className="register-directive">{t.docDirectiveCol}</th>
                <th style={{ width: 110 }}>{t.docStorageLocationCol}</th>
                <th style={{ width: 80, textAlign: 'center' }}>{t.actionsHeader}</th>
              </tr>
            </thead>
            <tbody>
              {filteredDocs.length === 0 ? (
                <tr>
                  <td colSpan={17} style={{ textAlign: 'center', padding: '48px 16px', color: 'var(--text-muted)' }}>
                    <FileText size={32} style={{ marginBottom: 8, opacity: 0.5 }} />
                    <div>{t.noIncomingDocsFound}</div>
                  </td>
                </tr>
              ) : (
                filteredDocs.map((doc, index) => (
                  <tr
                    key={doc.id}
                    className="table-row-hover"
                    onClick={() => onSelectDocument(doc)}
                    style={{ cursor: 'pointer' }}
                  >
                    {/* 1. STT */}
                    <td className="register-index" style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
                      {index + 1}
                    </td>

                    {/* 2. Số đến */}
                    <td className="register-number" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                      <span className="mono-code" style={{ fontSize: 12 }}>
                        {doc.document_number}
                      </span>
                    </td>

                    {/* 3. Ngày đến */}
                    <td className="register-date" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      {doc.received_date || '—'}
                    </td>

                    {/* 4. Số / Ký hiệu gốc */}
                    <td style={{ fontSize: 12, fontWeight: 500, color: 'var(--accent-blue)' }}>
                      {doc.original_doc_number || '—'}
                    </td>

                    {/* 5. Ngày VB gốc */}
                    <td className="register-date" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      {doc.issue_date || '—'}
                    </td>

                    {/* 6. Cơ quan gửi */}
                    <td style={{ fontSize: 12, color: 'var(--text-primary)', fontWeight: 500 }}>
                      {doc.issuer || '—'}
                    </td>

                    {/* 7. Loại VB */}
                    <td>
                      <span className="type-tag" style={{ fontSize: 11 }}>
                        {doc.doc_category || doc.doc_type}
                      </span>
                    </td>

                    {/* 8. Trích yếu */}
                    <td className="register-title">
                      <div className="table-title" title={doc.title}>{doc.title}</div>
                      {doc.file_name && (
                        <span className="table-file-badge" title={doc.file_name}>
                          📎 {doc.file_name}
                        </span>
                      )}
                    </td>

                    {/* 9. Độ khẩn */}
                    <td style={{ fontSize: 12 }}>
                      {renderUrgency(doc.urgency_level)}
                    </td>

                    {/* 10. Bộ phận xử lý */}
                    <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      {doc.department || '—'}
                    </td>

                    {/* 11. Người xử lý */}
                    <td style={{ fontSize: 12, color: 'var(--text-primary)' }}>
                      {doc.handler || '—'}
                    </td>

                    {/* 12. Hạn xử lý */}
                    <td style={{ fontSize: 12 }}>
                      {renderDueDate(doc)}
                    </td>

                    {/* 13. Tình trạng */}
                    <td>{getStatusBadge(doc)}</td>

                    {/* 14. Phúc đáp số */}
                    <td style={{ fontSize: 12 }}>
                      {renderLinkedDoc(doc.linked_doc_number)}
                    </td>

                    {/* 15. Ý kiến chỉ đạo */}
                    <td style={{ fontSize: 12, maxWidth: 240 }}>
                      {renderDirective(doc.directive)}
                    </td>

                    {/* 16. Lưu bản gốc */}
                    <td style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {doc.storage_location || '—'}
                    </td>

                    {/* 17. Thao tác */}
                    <td style={{ textAlign: 'center' }} onClick={e => e.stopPropagation()}>
                      <div style={{ display: 'inline-flex', gap: 4 }}>
                        <button
                          className="kt-icon"
                          title={t.viewDetailAction}
                          onClick={() => onSelectDocument(doc)}
                        >
                          <Eye size={14} />
                        </button>
                        <button
                          className="kt-icon"
                          title={t.deleteRecordTooltip}
                          onClick={() => onDeleteDocument(doc)}
                        >
                          <Trash2 size={14} color="var(--urgent-text)" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {subTab === 'outgoing' && (
          /* SỔ CÔNG VĂN ĐI: Exactly 15 columns in thead and tbody */
          <table className="excel-table">
            <thead>
              <tr>
                <th className="register-index" style={{ width: 48, textAlign: 'center' }}>{t.stt}</th>
                <th className="register-number" style={{ width: 150 }}>{t.docOutgoingNumberCol}</th>
                <th style={{ width: 100 }}>{t.docOutgoingDateCol}</th>
                <th style={{ width: 105 }}>{t.docTypeCol}</th>
                <th style={{ width: 140 }}>{t.docDraftingDeptCol}</th>
                <th style={{ width: 125 }}>{t.docDrafterCol}</th>
                <th style={{ width: 125 }}>{t.docSignerCol}</th>
                <th className="register-title" style={{ minWidth: 280 }}>{t.docTitleCol}</th>
                <th style={{ width: 180 }}>{t.docRecipientCol}</th>
                <th style={{ width: 90 }}>{t.docUrgencyCol}</th>
                <th style={{ width: 130 }}>{t.docReplyToIncomingCol}</th>
                <th style={{ width: 120 }}>{t.docSendMethodCol}</th>
                <th style={{ width: 130 }}>{t.docStatusCol}</th>
                <th style={{ width: 110 }}>{t.docStorageLocationCol}</th>
                <th style={{ width: 80, textAlign: 'center' }}>{t.actionsHeader}</th>
              </tr>
            </thead>
            <tbody>
              {filteredDocs.length === 0 ? (
                <tr>
                  <td colSpan={15} style={{ textAlign: 'center', padding: '48px 16px', color: 'var(--text-muted)' }}>
                    <FileText size={32} style={{ marginBottom: 8, opacity: 0.5 }} />
                    <div>{t.noOutgoingDocsFound}</div>
                  </td>
                </tr>
              ) : (
                filteredDocs.map((doc, index) => (
                  <tr
                    key={doc.id}
                    className="table-row-hover"
                    onClick={() => onSelectDocument(doc)}
                    style={{ cursor: 'pointer' }}
                  >
                    {/* 1. STT */}
                    <td className="register-index" style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
                      {index + 1}
                    </td>

                    {/* 2. Số đi */}
                    <td className="register-number" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                      <span className="mono-code" style={{ fontSize: 12 }}>
                        {doc.document_number}
                      </span>
                    </td>

                    {/* 3. Ngày ban hành */}
                    <td className="register-date" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      {doc.issue_date || '—'}
                    </td>

                    {/* 4. Loại VB */}
                    <td>
                      <span className="type-tag" style={{ fontSize: 11 }}>
                        {doc.doc_category || doc.doc_type}
                      </span>
                    </td>

                    {/* 5. Bộ phận soạn */}
                    <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      {doc.department || '—'}
                    </td>

                    {/* 6. Người soạn */}
                    <td style={{ fontSize: 12, color: 'var(--text-primary)' }}>
                      {doc.handler || '—'}
                    </td>

                    {/* 7. Người ký */}
                    <td style={{ fontSize: 12, color: 'var(--text-primary)', fontWeight: 500 }}>
                      {doc.signer || '—'}
                    </td>

                    {/* 8. Trích yếu nội dung */}
                    <td className="register-title">
                      <div className="table-title" title={doc.title}>{doc.title}</div>
                      {doc.file_name && (
                        <span className="table-file-badge" title={doc.file_name}>
                          📎 {doc.file_name}
                        </span>
                      )}
                    </td>

                    {/* 9. Nơi nhận */}
                    <td style={{ fontSize: 12, color: 'var(--text-primary)', fontWeight: 500 }}>
                      {doc.recipient || doc.issuer || '—'}
                    </td>

                    {/* 10. Độ khẩn */}
                    <td style={{ fontSize: 12 }}>
                      {renderUrgency(doc.urgency_level)}
                    </td>

                    {/* 11. Phúc đáp CV đến */}
                    <td style={{ fontSize: 12 }}>
                      {renderLinkedDoc(doc.linked_doc_number)}
                    </td>

                    {/* 12. Hình thức gửi */}
                    <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      {doc.send_method || t.defaultSendMethod}
                    </td>

                    {/* 13. Tình trạng */}
                    <td>{getStatusBadge(doc)}</td>

                    {/* 14. Lưu bản gốc */}
                    <td style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {doc.storage_location || '—'}
                    </td>

                    {/* 15. Thao tác */}
                    <td style={{ textAlign: 'center' }} onClick={e => e.stopPropagation()}>
                      <div style={{ display: 'inline-flex', gap: 4 }}>
                        <button
                          className="kt-icon"
                          title={t.viewDetailAction}
                          onClick={() => onSelectDocument(doc)}
                        >
                          <Eye size={14} />
                        </button>
                        <button
                          className="kt-icon"
                          title={t.deleteRecordTooltip}
                          onClick={() => onDeleteDocument(doc)}
                        >
                          <Trash2 size={14} color="var(--urgent-text)" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {(subTab === 'search' || subTab === 'internal') && (
          /* TRA CỨU TOÀN BỘ HOẶC VB NỘI BỘ & QUYẾT ĐỊNH: Exactly 14 columns in thead and tbody */
          <table className="excel-table">
            <thead>
              <tr>
                <th className="register-index" style={{ width: 48, textAlign: 'center' }}>{t.stt}</th>
                <th style={{ width: 95, textAlign: 'center' }}>{t.docClassificationCol}</th>
                <th className="register-number" style={{ width: 140 }}>{t.docNumberCol}</th>
                <th style={{ width: 130 }}>{t.docLinkedNumberCol}</th>
                <th style={{ width: 100 }}>{t.docDateCol}</th>
                <th style={{ width: 105 }}>{t.docTypeCol}</th>
                <th className="register-title" style={{ minWidth: 270 }}>{t.docTitleCol}</th>
                <th style={{ width: 180 }}>{t.docIssuerRecipientCol}</th>
                <th style={{ width: 130 }}>{t.departmentCol}</th>
                <th style={{ width: 130 }}>{t.docInChargeCol}</th>
                <th style={{ width: 100 }}>{t.dueDateLabel}</th>
                <th style={{ width: 90 }}>{t.docUrgencyCol}</th>
                <th style={{ width: 130 }}>{t.docStatusCol}</th>
                <th style={{ width: 110 }}>{t.docStorageLocationCol}</th>
                <th style={{ width: 80, textAlign: 'center' }}>{t.actionsHeader}</th>
              </tr>
            </thead>
            <tbody>
              {filteredDocs.length === 0 ? (
                <tr>
                  <td colSpan={15} style={{ textAlign: 'center', padding: '48px 16px', color: 'var(--text-muted)' }}>
                    <FileText size={32} style={{ marginBottom: 8, opacity: 0.5 }} />
                    <div>
                      {subTab === 'internal'
                        ? t.noInternalDocsFound
                        : t.noSearchDocsFound}
                    </div>
                  </td>
                </tr>
              ) : (
                filteredDocs.map((doc, index) => {
                  const isOutgoing = workflowKind(doc.doc_type) === 'outgoing';
                  const isDecision = doc.doc_type === 'decision';
                  const isInternal = isInternalDocument(doc.doc_type);

                  return (
                    <tr
                      key={doc.id}
                      className="table-row-hover"
                      onClick={() => onSelectDocument(doc)}
                      style={{ cursor: 'pointer' }}
                    >
                      {/* 1. STT */}
                      <td className="register-index" style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
                        {index + 1}
                      </td>

                      {/* 2. Phân loại */}
                      <td style={{ textAlign: 'center' }}>
                        {isInternal && !isDecision ? (
                          <span className="status-badge warning" style={{ fontSize: 11 }}>
                            {documentTypeLabel(t, doc.doc_type)}
                          </span>
                        ) : isOutgoing ? (
                          <span className="status-badge gray" style={{ fontSize: 11 }}>
                            {t.badgeOutgoing}
                          </span>
                        ) : isDecision ? (
                          <span className="status-badge warning" style={{ fontSize: 11 }}>
                            {t.badgeDecision}
                          </span>
                        ) : (
                          <span className="status-badge gray" style={{ fontSize: 11 }}>
                            {doc.doc_type === 'incoming' ? t.badgeIncoming : documentTypeLabel(t, doc.doc_type)}
                          </span>
                        )}
                      </td>

                      {/* 3. Số hiệu VB */}
                      <td className="register-number" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                        <span className="mono-code" style={{ fontSize: 12 }}>
                          {doc.document_number}
                        </span>
                      </td>

                      {/* 4. Số gốc / Liên kết */}
                      <td style={{ fontSize: 12 }}>
                        {doc.original_doc_number || doc.linked_doc_number ? (
                          <span style={{ color: 'var(--accent-blue)', fontWeight: 500 }}>
                            {doc.original_doc_number || doc.linked_doc_number}
                          </span>
                        ) : (
                          <span style={{ color: 'var(--text-muted)' }}>—</span>
                        )}
                      </td>

                      {/* 5. Ngày VB */}
                      <td className="register-date" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        {doc.received_date || doc.issue_date || '—'}
                      </td>

                      {/* 6. Loại VB */}
                      <td>
                        <span className="type-tag" style={{ fontSize: 11 }}>
                          {doc.doc_category || documentTypeLabel(t, doc.doc_type)}
                        </span>
                      </td>

                      {/* 7. Trích yếu */}
                      <td className="register-title">
                        <div className="table-title" title={doc.title}>{doc.title}</div>
                        {doc.file_name && (
                          <span className="table-file-badge" title={doc.file_name}>
                            📎 {doc.file_name}
                          </span>
                        )}
                      </td>

                      {/* 8. Cơ quan gửi / Nơi nhận */}
                      <td style={{ fontSize: 12, color: 'var(--text-primary)', fontWeight: 500 }}>
                        {isOutgoing ? (doc.recipient || doc.issuer || '—') : (doc.issuer || '—')}
                      </td>

                      {/* 9. Bộ phận */}
                      <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        {doc.department || '—'}
                      </td>

                      {/* 10. Người phụ trách / Ký */}
                      <td style={{ fontSize: 12, color: 'var(--text-primary)' }}>
                        {isOutgoing ? (doc.signer || doc.handler || '—') : (doc.handler || doc.signer || '—')}
                      </td>
                      <td style={{ fontSize: 12 }}>{renderDueDate(doc)}</td>

                      {/* 11. Độ khẩn */}
                      <td style={{ fontSize: 12 }}>
                        {renderUrgency(doc.urgency_level)}
                      </td>

                      {/* 12. Tình trạng */}
                      <td>{getStatusBadge(doc)}</td>

                      {/* 13. Lưu bản gốc */}
                      <td style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {doc.storage_location || '—'}
                      </td>

                      {/* 14. Thao tác */}
                      <td style={{ textAlign: 'center' }} onClick={e => e.stopPropagation()}>
                        <div style={{ display: 'inline-flex', gap: 4 }}>
                          <button
                            className="kt-icon"
                            title={t.viewDetailAction}
                            onClick={() => onSelectDocument(doc)}
                          >
                            <Eye size={14} />
                          </button>
                          {isAdmin && (
                            <button
                              className="kt-icon"
                              title={t.deleteRecordTooltip}
                              onClick={() => onDeleteDocument(doc)}
                            >
                              <Trash2 size={14} color="var(--urgent-text)" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}
      </div>

      {/* Table Footer with Summary */}
      <div className="table-footer-bar">
        <div>
          {t.docFooterDisplaying} <strong>{filteredDocs.length}</strong> / {documents.length} {t.docFooterDocsUnit}
          {filterDepartment !== 'all' && ` · ${t.departmentCol}: ${filterDepartment}`}
          {filterStatus !== 'all' && ` · ${t.docStatusCol}: ${filterStatus}`}
          {filterUrgency !== 'all' && ` · ${t.docUrgencyCol}: ${urgencyLabel(t, filterUrgency)}`}
          {filterYear !== 'all' && ` · ${t.yearFormat}: ${filterYear}`}
        </div>
        <div className="register-footer-hints">
          <span>{t.docFooterClickHint}</span>
          <span>{t.docFooterShortcutHint}</span>
        </div>
      </div>

      {/* Excel Manager Modal for Documents */}
      <ExcelManagerModal
        isOpen={isExcelModalOpen}
        onClose={() => setIsExcelModalOpen(false)}
        type="document"
        onImportConfirm={handleBulkImportConfirm}
        onSuccess={() => {
          if (onRefreshDocuments) onRefreshDocuments();
        }}
      />
    </div>
  );
};
