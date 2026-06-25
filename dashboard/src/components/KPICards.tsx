'use client';

import { useState, useEffect, useCallback, type FC } from 'react';

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

// ── OverviewData: shape of the /api/overview response ─────────────────────────
// This mirrors the ClickHouse query that aggregates the packages table:
//   • totalPackages — COUNT(*) from ReplacingMergeTree with FINAL modifier
//   • inTransit — WHERE status = 'in_transit' (active packages in motion)
//   • delivered — WHERE status = 'delivered' (completed deliveries)
//   • avgDeliveryTime — AVG of (delivered_at - created_at) across completed rows
// These four metrics form the top-level "pulse" of the logistics pipeline.
interface OverviewData {
  totalPackages: number;
  inTransit: number;
  delivered: number;
  avgDeliveryTime: number;
}

// ── KpiCard: declarative card definition ─────────────────────────────────────
// Each KPI card is defined as data (not JSX) to separate configuration from
// rendering. Adding a 5th KPI is a one-line addition to KPI_DEFS — no component
// changes needed. The key: keyof OverviewData ensures the map is type-safe:
// you can't reference a field that doesn't exist in the API response.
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

// ── KPI color semantics ───────────────────────────────────────────────────────
// Each KPI has a distinct accent color that serves as both visual identity
// and the color bar at the bottom of the card:
//   🟣 #6366f1 (indigo) — Total Packages: primary metric, brand accent
//   🟠 #f59e0b (amber)  — In Transit: "in progress" / caution
//   🟢 #22c55e (green)  — Delivered: success / completion
//   🟣 #8b5cf6 (violet) — Avg Delivery Time: derived metric, secondary accent
//
// The color bar at the bottom of each card is position:absolute with 3px height
// — subtle enough not to distract, visible enough to scan visually.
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

// ── Skeleton shimmer pattern ──────────────────────────────────────────────────
// While data loads, a skeleton placeholder is shown INSTEAD of a spinner.
// Why skeletons over spinners? Spinners convey "wait" but give no shape hint.
// Skeletons convey "content is loading into this shape" — they reduce perceived
// wait time by previewing the layout before data arrives.
//
// The shimmer animation (linear-gradient + backgroundSize: 200% + keyframe)
// moves a highlight across a gray rectangle. This is purely CSS — no JS
// animation overhead. The gradient is:
//   #21262d (card bg) → #30363d (highlight) → #21262d (card bg)
// creating a "sweep" effect as background-position shifts.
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
  // ── State: data | loading | error — a 3-state pattern ──────────────────────
  // Many dashboards make the mistake of boolean isLoading. But fetching has
  // 3 states: loading, error, success. Using |null for data lets us
  // distinguish "not loaded yet" (loading=true) from "loaded but empty"
  // (loading=false, data.totalPackages===0). This maps to 4 UI states:
  // skeleton → error → empty → data.
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // ── Why useCallback for fetchData ──────────────────────────────────────────
  // fetchData is passed as a dependency to useEffect. Without useCallback,
  // a new function reference is created on every render, causing the effect
  // to re-run infinitely. useCallback memoizes the function with an empty
  // dependency array [] — the reference is stable for the component's lifetime.
  // This is essential for the interval-based auto-refresh pattern.
  const fetchData = useCallback(async (): Promise<void> => {
    try {
      // ── Why fetch from /api/overview ───────────────────────────────────────
      // Don't connect to ClickHouse directly from the frontend. The /api/overview
      // route is a Next.js API route that proxies to ClickHouse. This:
      //   • Hides ClickHouse credentials from the browser (they're server-side)
      //   • Whitelist-validates query parameters (prevents SQL injection)
      //   • Allows response shaping (JSON formatting, error normalization)
      //   • Provides a single point for caching, rate-limiting, and auth
      const res = await fetch('/api/overview');
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${res.statusText}`);
      }
      const json: OverviewData = await res.json();
      setData(json);
      setError(null);
    } catch (err: unknown) {
      // ── Type-safe error handling ───────────────────────────────────────────
      // err is unknown (not any) because TypeScript strict mode is enabled.
      // We narrow with instanceof Error. This prevents accidentally accessing
      // .message on something that isn't an Error (like a string or number).
      const msg = err instanceof Error ? err.message : 'Failed to fetch overview data';
      setError(msg);
    } finally {
      // ── Always set loading = false ─────────────────────────────────────────
      // The finally block runs regardless of try/catch outcome. This ensures
      // the UI never gets stuck in a loading state, even on failure.
      setLoading(false);
    }
  }, []);

  // ── Initial fetch on mount ──────────────────────────────────────────────────
  // This effect fires once on component mount (fetchData reference is stable).
  // setLoading(true) resets to skeleton state before each fetch — important
  // because when the interval selector changes, we want to show the skeleton
  // again, not stale data.
  useEffect(() => {
    setLoading(true);
    fetchData();
  }, [fetchData]);

  // ── Auto-refresh: interval-based polling ────────────────────────────────────
  // When refreshEnabled is true, setInterval calls fetchData every 5000ms.
  // The cleanup function (return () => clearInterval(id)) is CRITICAL:
  //   • When refreshEnabled changes to false, the interval is cleared
  //   • When the component unmounts, the interval is cleared
  //   • Without cleanup, each toggle cycle would leak an interval that
  //     keeps making HTTP requests forever — a classic React memory leak
  //
  // The 5000ms (5-second) interval balances freshness with server load.
  // In a CDC pipeline, data arrives in near-real-time, so 5s is frequent
  // enough to feel live without overwhelming ClickHouse with queries.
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
  // ── Empty state: when data is null or all metrics are zero ─────────────────
  // This occurs when the pipeline hasn't started producing data yet.
  // Showing an informative message is better than rendering zeros —
  // zeros are ambiguous (broken pipeline? or actually no packages?).
  // The message clarifies the expectation.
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
          {/*
            ── Why KPI cards are top-level ────────────────────────────────────
            KPIs answer "what's happening?" before charts answer "why?"
            This follows the visual information-seeking hierarchy:
            summary → detail. For a logistics operator, the first question is
            always "how many packages are active?" — the charts provide
            temporal and distribution context only after the big picture.
          */}
          <div style={{ ...styles.kpiValue, color: def.color }}>
            {def.format(data[def.key])}
          </div>
          {/*
            ── Color bar: visual identity per KPI ─────────────────────────────
            Each card has a 3px color bar at the bottom. This serves two purposes:
              1. Quick visual scanning — the eye finds the green bar for "Delivered"
                 without reading the label
              2. Category grouping — all four cards look like a cohesive set,
                 but each is individually identifiable by color
          */}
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
    // tabular-nums ensures all digits have equal width — without it,
    // numbers like 1,234 and 9,876 would have different widths, causing
    // the value to "jitter" left-right when polling refreshes the number.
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

// ── Skeleton shimmer line generator ───────────────────────────────────────────
// Returns a CSSProperties object for a single skeleton line of width w.
// The gradient animation moves the "shine" from left to right via CSS keyframes.
// backgroundSize: 200% means the gradient is twice the element width,
// and animation shifts background-position from 200% to -200%.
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
