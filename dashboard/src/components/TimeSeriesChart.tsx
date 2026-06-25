// ── "use client" directive ─────────────────────────────────────────────────────
// This component uses Recharts (AreaChart, ResponsiveContainer) which render
// SVGs with browser-specific DOM APIs (ResizeObserver, SVG elements). It also
// uses useState/useEffect for interval selection and auto-refresh polling.
'use client';

import { useState, useEffect, useCallback, type FC } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';

// ── Interval type: time window selector ───────────────────────────────────────
// Instead of free-form date pickers, we offer 3 preset intervals. This reduces
// cognitive load (no calendar widget) and aligns with common logistics queries:
//   24h — what happened today?
//   7d  — weekly trend analysis
//   30d — monthly or period-over-period comparisons
type Interval = '24h' | '7d' | '30d';

// ── TimeSeriesPoint: each data point from ClickHouse ───────────────────────────
// The ClickHouse query uses WITH FILL to produce these rows. Even though all
// hours are collapsed into one column ("hour"), the `count` field is 0 for
// hours with no deliveries. This is critical: without WITH FILL, Recharts
// would connect sparse data points, or worse, show misleading spikes.
interface TimeSeriesPoint {
  hour: string;
  count: number;
}

interface TimeSeriesChartProps {
  refreshEnabled: boolean;
}

const INTERVALS: { key: Interval; label: string }[] = [
  { key: '24h', label: '24h' },
  { key: '7d', label: '7d' },
  { key: '30d', label: '30d' },
];

// ── X-axis label formatter ────────────────────────────────────────────────────
// Formats ISO timestamps into human-readable "Mon DD, HH:MM" format.
// Falls back to raw string if parsing fails — never shows "NaN" to users.
const formatHour = (hour: string): string => {
  const d = new Date(hour);
  if (Number.isNaN(d.getTime())) return hour;
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const TimeSeriesChart: FC<TimeSeriesChartProps> = ({ refreshEnabled }) => {
  const [data, setData] = useState<TimeSeriesPoint[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  // ── Default to 7d ───────────────────────────────────────────────────────────
  // 7 days is the sweet spot for operations: enough data for trend spotting,
  // not so much that the chart becomes an unreadable squiggly line. 24h is
  // too narrow for patterns; 30d is often too granular at hourly resolution.
  const [interval, setInterval_] = useState<Interval>('7d');

  // ── useCallback stabilizes the function reference ───────────────────────────
  // The `interval` parameter is passed explicitly (not captured from closure)
  // to avoid stale closures. If we captured `interval` from the surrounding
  // scope, the useEffect that depends on [fetchData, interval] would need to
  // list interval independently anyway — this way, the dependency is explicit.
  const fetchData = useCallback(async (iv: Interval): Promise<void> => {
    try {
      const res = await fetch(`/api/timeseries?interval=${iv}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { data: TimeSeriesPoint[] };
      setData(json.data ?? []);
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to fetch time series');
      setData([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    fetchData(interval);
  }, [fetchData, interval]);

  // ── Auto-refresh with cleanup ───────────────────────────────────────────────
  useEffect(() => {
    if (!refreshEnabled) return;
    const id = setInterval(() => {
      fetchData(interval);
    }, 5000);
    return (): void => clearInterval(id);
  }, [refreshEnabled, interval, fetchData]);

  // ── Skeleton loading state ──────────────────────────────────────────────────
  // Shows a title skeleton + full chart-height shimmer block. This maintains
  // the card's layout dimensions, preventing the page from "jumping" when
  // real content replaces the skeleton.
  if (loading) {
    return (
      <div className="card" style={styles.card}>
        <div style={skeletonHeader(80)} />
        <div style={styles.skeletonChart} />
      </div>
    );
  }

  if (error !== null) {
    return (
      <div className="card" style={styles.card}>
        <div style={styles.errorBox}>
          <span>⚠️</span>
          <span style={styles.errorText}>{error}</span>
        </div>
      </div>
    );
  }

  // ── Empty data state with interval selector still visible ───────────────────
  // Important UX: even when there's no data, the interval selector remains
  // interactive. The user can switch intervals to see if data exists in another
  // range (e.g., 30d might have data when 24h doesn't).
  if (data.length === 0) {
    return (
      <div className="card" style={styles.card}>
        <div style={styles.selectorRow}>
          <span style={styles.cardTitle}>Hourly Deliveries</span>
          <div style={styles.selectorGroup}>
            {INTERVALS.map((iv) => (
              <button
                key={iv.key}
                onClick={() => setInterval_(iv.key)}
                style={
                  interval === iv.key
                    ? styles.selectorBtnActive
                    : styles.selectorBtn
                }
              >
                {iv.label}
              </button>
            ))}
          </div>
        </div>
        <div style={styles.emptyBox}>
          <span>No delivery data for the selected interval.</span>
        </div>
      </div>
    );
  }

  return (
    <div className="card" style={styles.card}>
      <div style={styles.selectorRow}>
        <span style={styles.cardTitle}>Hourly Deliveries</span>
        {/*
          ── Interval selector: segmented button group ─────────────────────────
          Three mutually exclusive options rendered as adjacent buttons.
          The active button uses #6366f1 (brand accent) background; inactive
          buttons are transparent with gray borders. This follows the "segmented
          control" pattern from iOS — compact, scannable, no dropdown needed
          for only 3 options.
        */}
        <div style={styles.selectorGroup}>
          {INTERVALS.map((iv) => (
            <button
              key={iv.key}
              onClick={() => setInterval_(iv.key)}
              style={
                interval === iv.key
                  ? styles.selectorBtnActive
                  : styles.selectorBtn
              }
            >
              {iv.label}
            </button>
          ))}
        </div>
      </div>

      <div style={styles.chartWrapper}>
        <ResponsiveContainer width="100%" height={280}>
          {/*
            ── Why AreaChart over LineChart ───────────────────────────────────
            An AreaChart fills the area under the line, creating a "filled"
            visual that emphasizes volume, not just trend direction. For hourly
            delivery counts, the filled area conveys "how much" at a glance —
            taller area = more deliveries. A LineChart would only show the
            boundary, which is harder to visually compare across time periods.

            ── Why gradient fill ──────────────────────────────────────────────
            The linearGradient (from 35% opacity at top to 2% at bottom) creates
            a "glow" effect beneath the area. This is more refined than a flat
            fill — it suggests depth and atmosphere without distraction. The
            gradient is defined once in <defs> and referenced by `fill="url(#colorCount)"`,
            so it doesn't affect rendering performance.
          */}
          <AreaChart data={data} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
            <defs>
              <linearGradient id="colorCount" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#6366f1" stopOpacity={0.35} />
                <stop offset="100%" stopColor="#6366f1" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            {/*
              ── Grid: dashed lines for readability ───────────────────────────
              strokeDasharray="3 3" creates dotted grid lines. The grid helps
              the eye track values across the X axis without visual clutter.
              Dark gray (#21262d) blends into the dark theme without competing.
            */}
            <CartesianGrid strokeDasharray="3 3" stroke="#21262d" />
            <XAxis
              dataKey="hour"
              tickFormatter={formatHour}
              tick={{ fontSize: 11, fill: '#8b949e' }}
              axisLine={{ stroke: '#21262d' }}
              tickLine={false}
              // interval="preserveStartEnd" ensures the first and last labels
              // are always shown, but intermediate labels are dropped as needed.
              // minTickGap={60} (pixels) prevents overlapping labels — Recharts
              // skips labels when they'd be closer than 60px apart.
              interval="preserveStartEnd"
              minTickGap={60}
            />
            <YAxis
              tick={{ fontSize: 11, fill: '#8b949e' }}
              axisLine={false}
              tickLine={false}
              // allowDecimals={false} — delivery counts are always integers.
              // Showing 3.5 deliveries would be confusing and meaningless.
              allowDecimals={false}
            />
            <Tooltip
              contentStyle={{
                backgroundColor: '#161b22',
                border: '1px solid #30363d',
                borderRadius: '6px',
                fontSize: '13px',
                color: '#e1e4e8',
              }}
              labelFormatter={formatHour}
              formatter={(value: number) => [`${value} deliveries`, 'Count']}
            />
            {/*
              ── Why monotone interpolation ───────────────────────────────────
              type="monotone" creates a smooth, natural-looking curve that
              preserves monotonicity (never overshoots or creates artificial
              peaks). This is preferred for time-series data because:
                • Linear — looks jagged and mechanical
                • Step — implies instantaneous changes (wrong for hourly data)
                • Monotone — smooth but data-honoring, ideal for trends
                • Natural/CatmullRom — can produce wild overshoots between points

              dot={false} removes individual data point markers — with hundreds
              of hourly data points, dots would create visual noise. The
              activeDot (r=4) appears only on hover to show the exact value.
            */}
            <Area
              type="monotone"
              dataKey="count"
              stroke="#6366f1"
              strokeWidth={2}
              fill="url(#colorCount)"
              dot={false}
              activeDot={{ r: 4, fill: '#6366f1', stroke: '#0f1117', strokeWidth: 2 }}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
};

function skeletonHeader(w: number): React.CSSProperties {
  return {
    width: `${w}px`,
    height: '14px',
    borderRadius: '4px',
    background: 'linear-gradient(90deg, #21262d 25%, #30363d 50%, #21262d 75%)',
    backgroundSize: '200% 100%',
    animation: 'shimmer 1.5s infinite',
  };
}

const styles: Record<string, React.CSSProperties> = {
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
  },
  selectorRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '12px',
  },
  cardTitle: {
    fontSize: '14px',
    fontWeight: 500,
    color: '#8b949e',
    textTransform: 'uppercase',
    letterSpacing: '0.5px',
  },
  selectorGroup: {
    display: 'flex',
    gap: '4px',
  },
  selectorBtn: {
    padding: '4px 12px',
    fontSize: '12px',
    fontWeight: 500,
    color: '#8b949e',
    backgroundColor: 'transparent',
    border: '1px solid #30363d',
    borderRadius: '4px',
    cursor: 'pointer',
    fontFamily: 'inherit',
    transition: 'all 0.15s ease',
  },
  selectorBtnActive: {
    padding: '4px 12px',
    fontSize: '12px',
    fontWeight: 500,
    color: '#e1e4e8',
    backgroundColor: '#6366f1',
    border: '1px solid #6366f1',
    borderRadius: '4px',
    cursor: 'pointer',
    fontFamily: 'inherit',
    transition: 'all 0.15s ease',
  },
  chartWrapper: {
    width: '100%',
  },
  skeletonChart: {
    width: '100%',
    height: '280px',
    borderRadius: '6px',
    background: 'linear-gradient(90deg, #21262d 25%, #30363d 50%, #21262d 75%)',
    backgroundSize: '200% 100%',
    animation: 'shimmer 1.5s infinite',
  },
  errorBox: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    padding: '16px 0',
  },
  errorText: {
    fontSize: '14px',
    color: '#f87171',
  },
  emptyBox: {
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
    height: '280px',
    color: '#8b949e',
    fontSize: '14px',
  },
};

export default TimeSeriesChart;
