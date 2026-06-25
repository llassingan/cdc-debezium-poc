// ── "use client" directive ─────────────────────────────────────────────────────
// Recharts LineChart renders SVG with ReferenceLine/ReferenceArea elements
// that require browser DOM. Also uses useState/useEffect for polling.
'use client';

import { useState, useEffect, useCallback, type FC } from 'react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ReferenceLine,
  ReferenceArea,
} from 'recharts';

// ── ZScorePoint: ClickHouse window function output ──────────────────────────────
// The ClickHouse query computes z-scores using window functions:
//   z_score = (pkg_count - AVG(pkg_count) OVER window) / STDDEV(pkg_count) OVER window
//
// A z-score of +2 means the hour had 2 standard deviations MORE packages than
// the rolling average. Z-scores are unitless and comparable across time scales,
// making them ideal for anomaly detection.
interface ZScorePoint {
  hour: string;
  pkg_count: number;
  z_score: number;
}

interface ZScoreChartProps {
  refreshEnabled: boolean;
}

const formatHour = (hour: string): string => {
  const d = new Date(hour);
  if (Number.isNaN(d.getTime())) return hour;
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
  });
};

// ── Z-score display formatter ──────────────────────────────────────────────────
// Small values (<0.01) are displayed as "0.00" to avoid showing ±0.00 when the
// value is effectively zero. The sigma (σ) suffix is the mathematical symbol
// for standard deviation — universally recognized in analytics contexts.
const formatZScore = (val: number): string => {
  if (Math.abs(val) < 0.01) return '0.00';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(2)}σ`;
};

const ZScoreChart: FC<ZScoreChartProps> = ({ refreshEnabled }) => {
  const [data, setData] = useState<ZScorePoint[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async (): Promise<void> => {
    try {
      // ── lookback=168: 168 hours = 7 days of rolling data ──────────────────
      // 168 hours provides enough context for mean and stddev to be stable.
      // Too short (e.g., 24h) and the baseline is noisy; too long (e.g., 720h)
      // and it's slow to react to genuine trend changes (concept drift).
      const res = await fetch('/api/zscore?lookback=168');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { data: ZScorePoint[] };
      setData(json.data ?? []);
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to fetch z-score data');
      setData([]);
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

  // ── Dynamic Y-axis domain ────────────────────────────────────────────────────
  // Instead of a fixed [-5, 5] domain, we compute the domain from the actual
  // data with 20% padding. This prevents two problems:
  //   1. All z-scores between -1 and 1 → the line looks flat if domain is [-5, 5]
  //   2. A spike over 5σ gets clipped if domain is [-5, 5]
  //
  // The minimum domain is always at least [-5, 5] so that the ±2σ and ±3σ
  // reference lines are always visible (they're the core feature of the chart).
  const yDomain = ((): [number, number] => {
    if (data.length === 0) return [-5, 5] as [number, number];
    const scores = data.map((d) => d.z_score);
    const absMax = Math.max(
      Math.abs(Math.max(...scores)),
      Math.abs(Math.min(...scores)),
      5,
    );
    const pad = absMax * 0.2;
    return [-absMax - pad, absMax + pad] as [number, number];
  })();

  if (loading) {
    return (
      <div className="card" style={styles.card}>
        <div style={skeletonLine(140)} />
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

  if (data.length === 0) {
    return (
      <div className="card" style={styles.card}>
        <span style={styles.cardTitle}>Delivery Volume Z-Scores</span>
        <div style={styles.emptyBox}>
          <span>No z-score data available.</span>
        </div>
      </div>
    );
  }

  return (
    <div className="card" style={styles.card}>
      <span style={styles.cardTitle}>Delivery Volume Z-Scores</span>

      <div style={styles.chartWrapper}>
        <ResponsiveContainer width="100%" height={280}>
          <LineChart data={data} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
            {/*
              ── ReferenceArea: z-score threshold bands ──────────────────────
              These semi-transparent colored bands provide instant visual
              context for anomaly severity — no need to read axis labels:

              GREEN band: [-2σ, +2σ] — NORMAL range
                ~95% of data falls within ±2σ in a normal distribution.
                Values here are unremarkable.

              YELLOW band: [+2σ, +3σ] and [-3σ, -2σ] — WARNING range
                These values are unusual (~4% of data) but not necessarily
                alarming. They warrant monitoring but don't trigger alerts.

              RED band: beyond ±3σ — CRITICAL range
                Values beyond 3σ (~0.3% of data) are extreme outliers.
                These likely indicate: data generator spike, CDC pipeline
                backlog clearing, a real logistics event, or a bug.

              The fillOpacity is kept very low (0.04-0.06) so the bands don't
              visually dominate the z-score line itself. The line should remain
              the primary visual element.
            */}
            <ReferenceArea
              y1={-2}
              y2={2}
              fill="#22c55e"
              fillOpacity={0.04}
              stroke="none"
            />
            <ReferenceArea
              y1={2}
              y2={3}
              fill="#f59e0b"
              fillOpacity={0.04}
              stroke="none"
            />
            <ReferenceArea
              y1={-3}
              y2={-2}
              fill="#f59e0b"
              fillOpacity={0.04}
              stroke="none"
            />
            {/*
              The extreme ReferenceAreas use the dynamic yDomain[0]/yDomain[1]
              as their boundaries (not ∞) because Recharts needs finite values.
              This means the red band covers from ±3σ to the chart edge.
            */}
            <ReferenceArea
              y1={3}
              y2={yDomain[1]}
              fill="#ef4444"
              fillOpacity={0.06}
              stroke="none"
            />
            <ReferenceArea
              y1={yDomain[0]}
              y2={-3}
              fill="#ef4444"
              fillOpacity={0.06}
              stroke="none"
            />

            <CartesianGrid strokeDasharray="3 3" stroke="#21262d" />
            <XAxis
              dataKey="hour"
              tickFormatter={formatHour}
              tick={{ fontSize: 11, fill: '#8b949e' }}
              axisLine={{ stroke: '#21262d' }}
              tickLine={false}
              interval="preserveStartEnd"
              minTickGap={60}
            />
            <YAxis
              domain={yDomain}
              tick={{ fontSize: 11, fill: '#8b949e' }}
              axisLine={false}
              tickLine={false}
              // Y-axis labels include σ (sigma) suffix to reinforce that
              // these are standard deviations, not raw package counts.
              tickFormatter={(v: number) => `${v.toFixed(0)}σ`}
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
              formatter={(value: number, name: string) => {
                if (name === 'z_score') return [formatZScore(value), 'Z-Score'];
                return [`${value} packages`, 'Count'];
              }}
            />

            {/*
              ── Why ReferenceLine at ±2σ and ±3σ ────────────────────────────
              These are the standard statistical thresholds for anomaly detection:

              ±2σ (Warning line, amber):
                Corresponds to ~95% confidence interval. Values outside this
                range are statistically unusual. Displayed as a dashed amber
                line because it's "pay attention" level, not "act now."

              ±3σ (Critical line, red):
                Only ~0.3% of data falls outside ±3σ in a normal distribution.
                These are severe outliers. Displayed as a dashed red line.

              The lines use strokeDasharray="6 4" for a dashed/dotted appearance —
              this visually distinguishes them from the solid z-score line and
              from the CartesianGrid (which uses "3 3").
            */}
            <ReferenceLine
              y={2}
              stroke="#f59e0b"
              strokeDasharray="6 4"
              strokeWidth={1}
              label={{
                value: 'Warning ±2σ',
                position: 'right',
                fill: '#f59e0b',
                fontSize: 10,
              }}
            />
            <ReferenceLine
              y={-2}
              stroke="#f59e0b"
              strokeDasharray="6 4"
              strokeWidth={1}
            />
            <ReferenceLine
              y={3}
              stroke="#ef4444"
              strokeDasharray="6 4"
              strokeWidth={1}
              label={{
                value: 'Critical ±3σ',
                position: 'right',
                fill: '#ef4444',
                fontSize: 10,
              }}
            />
            <ReferenceLine
              y={-3}
              stroke="#ef4444"
              strokeDasharray="6 4"
              strokeWidth={1}
            />

            {/*
              ── Why a LineChart for z-scores ────────────────────────────────
              Z-scores are inherently a time-series signal. A LineChart with
              dot={false} creates a clean signal trace. Unlike the delivery
              count chart (which uses AreaChart to emphasize volume), z-scores
              are about the SHAPE of the signal — where it crosses threshold
              lines — so a thin line is more effective than a filled area.
            */}
            <Line
              type="monotone"
              dataKey="z_score"
              stroke="#6366f1"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4, fill: '#6366f1', stroke: '#0f1117', strokeWidth: 2 }}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>

      {/*
        ── Custom legend: color-coded swatches ────────────────────────────────
        Recharts' built-in Legend doesn't handle Reference lines/areas well,
        so we build a custom legend row below the chart. Each swatch is a
        10x10px colored square with a label. This is more flexible than
        Recharts Legend and can include contextual descriptions.
      */}
      <div style={styles.legendRow}>
        <div style={styles.legendItem}>
          <span style={{ ...styles.legendSwatch, backgroundColor: '#22c55e' }} />
          <span style={styles.legendLabel}>Normal (±2σ)</span>
        </div>
        <div style={styles.legendItem}>
          <span style={{ ...styles.legendSwatch, backgroundColor: '#f59e0b' }} />
          <span style={styles.legendLabel}>Warning (±2-3σ)</span>
        </div>
        <div style={styles.legendItem}>
          <span style={{ ...styles.legendSwatch, backgroundColor: '#ef4444' }} />
          <span style={styles.legendLabel}>Critical (&gt;±3σ)</span>
        </div>
      </div>
    </div>
  );
};

function skeletonLine(w: number): React.CSSProperties {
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
    gap: '12px',
  },
  cardTitle: {
    fontSize: '14px',
    fontWeight: 500,
    color: '#8b949e',
    textTransform: 'uppercase',
    letterSpacing: '0.5px',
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
  legendRow: {
    display: 'flex',
    gap: '16px',
    flexWrap: 'wrap',
    paddingTop: '4px',
  },
  legendItem: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
  },
  legendSwatch: {
    width: '10px',
    height: '10px',
    borderRadius: '2px',
    opacity: 0.5,
  },
  legendLabel: {
    fontSize: '11px',
    color: '#8b949e',
  },
};

export default ZScoreChart;
