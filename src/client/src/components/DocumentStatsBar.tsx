import React from 'react';
import { ArrowDownLeft, ArrowUpRight, Clock, AlertCircle, AlertTriangle, CheckCircle } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext.tsx';

export interface DocumentStatsBarProps {
  compact?: boolean;
  stats: {
    totalIncoming?: number;
    totalOutgoing?: number;
    totalInternalIncoming?: number;
    totalInternalOutgoing?: number;
    incomingProcessing?: number;
    incomingOverdue?: number;
    incomingExpiringSoon?: number;
    incomingCompleted?: number;
    onTimeRate?: number;
  } | null;
  currentFilter: string;
  onSelectFilter: (filter: any) => void;
}

export const DocumentStatsBar: React.FC<DocumentStatsBarProps> = ({
  stats,
  compact,
  currentFilter,
  onSelectFilter,
}) => {
  const { t, tf } = useLanguage();
  if (!stats) return null;

  const cards = [
    {
      id: 'docs_incoming',
      label: t.totalIncomingStat,
      value: stats.totalIncoming ?? 0,
      icon: <ArrowDownLeft size={16} color="var(--accent-primary)" />,
      badgeClass: '',
      active: currentFilter === 'docs_incoming' || currentFilter === 'docs_all',
    },
    {
      id: 'docs_outgoing',
      label: t.totalOutgoingStat,
      value: stats.totalOutgoing ?? 0,
      icon: <ArrowUpRight size={16} color="var(--accent-primary)" />,
      badgeClass: '',
      active: currentFilter === 'docs_outgoing',
    },
    {
      id: 'docs_internal_incoming',
      label: t.internalIncomingTab,
      value: stats.totalInternalIncoming ?? 0,
      icon: <ArrowDownLeft size={16} />,
      badgeClass: '',
      active: currentFilter === 'docs_internal_incoming',
    },
    {
      id: 'docs_internal_outgoing',
      label: t.internalOutgoingTab,
      value: stats.totalInternalOutgoing ?? 0,
      icon: <ArrowUpRight size={16} />,
      badgeClass: '',
      active: currentFilter === 'docs_internal_outgoing',
    },
    {
      id: 'docs_incoming_processing',
      label: t.processingStat,
      value: stats.incomingProcessing ?? 0,
      icon: <Clock size={16} color="var(--accent-primary)" />,
      badgeClass: 'info',
      active: currentFilter === 'docs_incoming_processing',
    },
    {
      id: 'docs_incoming_overdue',
      label: t.overdueStat,
      value: stats.incomingOverdue ?? 0,
      icon: <AlertCircle size={16} color="var(--urgent-dot)" />,
      badgeClass: 'urgent',
      active: currentFilter === 'docs_incoming_overdue',
    },
    {
      id: 'docs_incoming_expiring',
      label: t.expiringSoon3dStat,
      value: stats.incomingExpiringSoon ?? 0,
      icon: <AlertTriangle size={16} color="var(--warning-dot)" />,
      badgeClass: 'warning',
      active: currentFilter === 'docs_incoming_expiring',
    },
    {
      id: 'docs_incoming_completed',
      label: t.onTimeRateStat,
      value: `${stats.onTimeRate ?? 100}%`,
      subtext: `${stats.incomingCompleted ?? 0} ${t.completedStatSuffix}`,
      icon: <CheckCircle size={16} color="var(--success-dot)" />,
      badgeClass: 'success',
      active: currentFilter === 'docs_incoming_completed',
    },
  ];

  const visibleCards = cards.filter(card => {
    if (currentFilter === 'docs_internal' || currentFilter === 'docs_decision') {
      return card.id.startsWith('docs_internal_');
    }
    if (currentFilter.startsWith('docs_internal_')) return card.id === currentFilter;
    return true;
  });

  if (compact) return (
    <div className="kt-menu-stats">
      {visibleCards.map(card => (
        <button type="button" key={card.id} onClick={() => onSelectFilter(card.id)}>
          <span>{card.label}</span><strong>{card.value}</strong>{card.subtext && <small>{card.subtext}</small>}
        </button>
      ))}
    </div>
  );

  return (
    <div className="contract-stats-bar document-stats-bar">
      {visibleCards.map(c => (
        <button type="button"
          key={c.id}
          className={`kt-stat ${c.active ? 'active-filter' : ''}`}
          aria-pressed={c.active}
          onClick={() => onSelectFilter(c.id)}
          title={tf('filterBy', { label: c.label })}
        >
          <span className="stat-card-icon">{c.icon}</span>
          <span className="stat-card-label">{c.label}{c.subtext && <small>{c.subtext}</small>}</span>
          <span className={`stat-card-value ${c.badgeClass}`}>{c.value}</span>
        </button>
      ))}
    </div>
  );
};
