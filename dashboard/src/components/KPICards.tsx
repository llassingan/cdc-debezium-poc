'use client';

import { useState, useEffect, useCallback, type FC } from 'react';

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface OverviewData {
  totalPackages: number;
  inTransit: number;
  delivered: number;
  avgDeliveryTime: number;
}

interface KpiCard {
  key: keyof OverviewData;
  label: string;
  format: (val: number) => string;
  icon: string;
  color: string;
}

interface KPICardsProps {
  refreshEnabled: boolean;
}

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

const KPI_DEFS: KpiCard[] = [
  {
    key: 'totalPackages',
    label: 'Total Packages',
    format: (v: number): string => v.toLocaleString(),
    icon: '📦',
    color: '#6366f1',
  },
  {
    key: 'inTransit',
    label: 'In Transit',
    format: (v: number): string => v.toLocaleString(),
    icon: '🚚',
    color: '#f59e0b',
  },
  {
    key: 'delivered',
    label: 'Delivered',
    format: (v: number): string => v.toLocaleString(),
    icon: '✅',
    color: '#22c55e',
  },
  {
    key: 'avgDeliveryTime',
    label: 'Avg Delivery Time',
    format: (v: number): string => `${v.toFixed(1)}h`,
    icon: '⏱️',
    color: '#8b5cf6',
  },
];

/* ------------------------------------------------------------------ */
/*  Skeleton                                                           */
/* ------------------------------------------------------------------ */

const SkeletonCard: FC = () => (
  <div className="card" style={styles.skeletonCard}>
    <div style={skeletonLine(60)} />
    <div style={skeletonLine(120)} />
  </div>
);

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

const KPICards: FC<KPICardsProps> = ({ refreshEnabled }) => {
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async (): Promise<void> => {
    try {
      const res = await fetch('/api/overview');
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${res.statusText}`);
      }
      const json: OverviewData = await res.json();
      setData(json);
      setError(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to fetch overview data';
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    if (!refreshEnabled) return;
    const id = setInterval(fetchData, 5000);
    return (): void => clearInterval(id);
  }, [refreshEnabled, fetchData]);

  /* ---- loading ---- */
  if (loading) {
    return (
      <div className="kpi-grid">
        {KPI_DEFS.map((k) => (
          <SkeletonCard key={k.key} />
        ))}
      </div>
    );
  }

  /* ---- error ---- */
  if (error !== null) {
    return (
      <div className="card" style={styles.errorCard}>
        <span style={styles.errorIcon}>⚠️</span>
        <span style={styles.errorText}>{error}</span>
      </div>
    );
  }

  /* ---- empty ---- */
  if (data === null || data.totalPackages === 0) {
    return (
      <div className="card" style={styles.emptyCard}>
        <span style={styles.emptyText}>No package data available yet.</span>
      </div>
    );
  }

  /* ---- render ---- */
  return (
    <div className="kpi-grid">
      {KPI_DEFS.map((def) => (
        <div key={def.key} className="card" style={styles.kpiCard}>
          <div style={styles.kpiHeader}>
            <span style={styles.kpiIcon}>{def.icon}</span>
            <span style={styles.kpiLabel}>{def.label}</span>
          </div>
          <div style={{ ...styles.kpiValue, color: def.color }}>
            {def.format(data[def.key])}
          </div>
          <div style={{ ...styles.kpiBar, backgroundColor: def.color }} />
        </div>
      ))}
    </div>
  );
};

/* ------------------------------------------------------------------ */
/*  Styles                                                             */
/* ------------------------------------------------------------------ */

const styles: Record<string, React.CSSProperties> = {
  kpiCard: {
    position: 'relative',
    overflow: 'hidden',
  },
  kpiHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    marginBottom: '12px',
  },
  kpiIcon: {
    fontSize: '16px',
  },
  kpiLabel: {
    fontSize: '13px',
    fontWeight: 500,
    color: '#8b949e',
    textTransform: 'uppercase',
    letterSpacing: '0.5px',
  },
  kpiValue: {
    fontSize: '32px',
    fontWeight: 700,
    lineHeight: 1,
    fontVariantNumeric: 'tabular-nums',
  },
  kpiBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    width: '100%',
    height: '3px',
    opacity: 0.5,
  },
  errorCard: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    padding: '20px',
  },
  errorIcon: {
    fontSize: '18px',
  },
  errorText: {
    fontSize: '14px',
    color: '#f87171',
  },
  emptyCard: {
    display: 'flex',
    justifyContent: 'center',
    padding: '32px',
  },
  emptyText: {
    fontSize: '14px',
    color: '#8b949e',
  },
  skeletonCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
    padding: '20px',
    minHeight: '100px',
  },
};

function skeletonLine(w: number): React.CSSProperties {
  return {
    width: `${w}px`,
    height: '16px',
    borderRadius: '4px',
    background: 'linear-gradient(90deg, #21262d 25%, #30363d 50%, #21262d 75%)',
    backgroundSize: '200% 100%',
    animation: 'shimmer 1.5s infinite',
  };
}

export default KPICards;
