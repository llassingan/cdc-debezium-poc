// ── "use client" directive ─────────────────────────────────────────────────────
// Recharts BarChart with Cell/LabelList uses SVG and ResizeObserver.
'use client';

import { useState, useEffect, useCallback, type FC } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Cell,
  LabelList,
} from 'recharts';

// ── CardinalityData: HLL (HyperLogLog) estimates from ClickHouse ───────────────
// ClickHouse's uniqCombined() uses the HyperLogLog algorithm to estimate
// cardinality (number of distinct values) with ~2% error and constant memory.
// This is vastly more efficient than COUNT(DISTINCT ...) which requires O(n)
// memory and sorts all values.
//
// The four metrics:
//   • uniqueTrackers — distinct tracking IDs across all packages
//   • activeCouriers — distinct couriers currently serving packages
//   • totalCities — distinct cities in the logistics network
//   • deliveredToday — packages delivered in the last 24 hours
interface CardinalityData {
  uniqueTrackers: number;
  activeCouriers: number;
  totalCities: number;
  deliveredToday: number;
}

// ── BarDatum: shape for Recharts BarChart data ────────────────────────────────
// Each object maps to one colored bar. The `name` field includes \n to create
// two-line X-axis labels — "Unique\nTrackers" renders as a compact 2-line label
// which fits better than a single long label.
interface BarDatum {
  name: string;
  value: number;
  color: string;
}

interface CardinalityChartProps {
  refreshEnabled: boolean;
}

const formatValue = (v: number): string => {
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return v.toLocaleString();
};

const CardinalityChart: FC<CardinalityChartProps> = ({ refreshEnabled }) => {
  const [data, setData] = useState<CardinalityData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async (): Promise<void> => {
    try {
      const res = await fetch('/api/cardinality');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: CardinalityData = await res.json();
      setData(json);
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to fetch cardinality data');
      setData(null);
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

  // ── Transform API data to Recharts-compatible array ─────────────────────────
  // The API returns a flat object; Recharts needs an array of {name, value, color}.
  // The color gradient from indigo (#6366f1) through violet (#8b5cf6, #a78bfa)
  // to green (#22c55e) creates a visual spectrum — the first three are related
  // cardinality metrics (purple family), while deliveredToday stands out as a
  // distinct business metric (green).
  const chartData: BarDatum[] = data
    ? [
        { name: 'Unique\nTrackers', value: data.uniqueTrackers, color: '#6366f1' },
        { name: 'Active\nCouriers', value: data.activeCouriers, color: '#8b5cf6' },
        { name: 'Total\nCities', value: data.totalCities, color: '#a78bfa' },
        { name: 'Delivered\nToday', value: data.deliveredToday, color: '#22c55e' },
      ]
    : [];

  if (loading) {
    return (
      <div className="card" style={styles.card}>
        <div style={skeletonLine(160)} />
        <div style={skeletonLine(120, true)} />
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

  if (data === null || (data.uniqueTrackers === 0 && data.activeCouriers === 0 && data.totalCities === 0 && data.deliveredToday === 0)) {
    return (
      <div className="card" style={styles.card}>
        <span style={styles.cardTitle}>Cardinality Estimates</span>
        <span style={styles.cardSubtitle}>HLL estimates (approximate)</span>
        <div style={styles.emptyBox}>
          <span>No cardinality data available.</span>
        </div>
      </div>
    );
  }

  return (
    <div className="card" style={styles.card}>
      <span style={styles.cardTitle}>Cardinality Estimates</span>
      {/*
        ── Why "HLL estimates" subtitle matters ──────────────────────────────
        HyperLogLog provides APPROXIMATE distinct counts (not exact). Without
        this subtitle, users might wonder why "Unique Trackers: 5,234" doesn't
        match a manual COUNT(DISTINCT tracker_id). The subtitle sets the
        expectation that these are ~2% accurate estimates — good enough for
        dashboard-level monitoring, but not for financial reconciliation.
      */}
      <span style={styles.cardSubtitle}>HLL estimates (approximate)</span>

      <div style={styles.chartWrapper}>
        <ResponsiveContainer width="100%" height={240}>
          {/*
            ── Why BarChart for 4 cardinality metrics ─────────────────────────
            Cardinality data is categorical — four distinct metrics, not a
            time series. A BarChart is the natural choice because:
              • Each bar represents one metric — visually comparable by height
              • The X-axis labels are metric names, not time values
              • The Y-axis shows count magnitude (which varies widely)
              • Color-coded bars (via Cell) add visual distinction

            A PieChart would work for proportions but loses absolute magnitude
            comparison. A LineChart would incorrectly imply time-series ordering.
            A Radar chart could work but is less familiar to logistics operators.

            barSize={48} and maxBarSize={64} — fixed bar width prevents bars
            from stretching absurdly when there are only 4 data points.
          */}
          <BarChart
            data={chartData}
            margin={{ top: 28, right: 8, left: -16, bottom: 0 }}
            barSize={48}
          >
            {/*
              vertical={false} — only horizontal grid lines. For a vertical
              bar chart, horizontal grid lines help compare bar heights.
            */}
            <CartesianGrid strokeDasharray="3 3" stroke="#21262d" vertical={false} />
            <XAxis
              dataKey="name"
              tick={{ fontSize: 11, fill: '#8b949e' }}
              axisLine={{ stroke: '#21262d' }}
              tickLine={false}
              // interval={0} — show ALL labels, even though there are only 4.
              // Without this, Recharts might skip labels when it thinks they
              // would overlap.
              interval={0}
            />
            <YAxis
              tick={{ fontSize: 11, fill: '#8b949e' }}
              axisLine={false}
              tickLine={false}
              tickFormatter={formatValue}
            />
            <Tooltip
              contentStyle={{
                backgroundColor: '#161b22',
                border: '1px solid #30363d',
                borderRadius: '6px',
                fontSize: '13px',
                color: '#e1e4e8',
              }}
              // formatter shows "HLL Estimate" as the unit to reinforce the
              // approximate nature of the data.
              formatter={(value: number) => [value.toLocaleString(), 'HLL Estimate']}
              // labelFormatter replaces \n with a space in tooltip labels,
              // since the tooltip has more room than the axis tick.
              labelFormatter={(label: string) => label.replace('\n', ' ')}
            />
            <Bar dataKey="value" radius={[4, 4, 0, 0]} maxBarSize={64}>
              {/*
                ── Cell: per-bar color assignment ─────────────────────────────
                Unlike most Recharts Bar charts that use a single `fill` prop,
                we use <Cell> components to assign different colors to each bar.
                This produces a multi-colored bar chart where each metric has
                its own visual identity — no legend needed.
              */}
              {chartData.map((entry, idx) => (
                <Cell key={`cell-${idx}`} fill={entry.color} />
              ))}
              {/*
                ── LabelList: value labels on top of bars ─────────────────────
                Shows the formatted value ABOVE each bar (position="top").
                This eliminates the need to hover for exact values. The font
                is small (11px) to avoid overlapping between bars. For 4
                metrics with simple labels, inline values are more scannable
                than a Y-axis grid.
              */}
              <LabelList
                dataKey="value"
                position="top"
                formatter={formatValue}
                style={{ fontSize: '11px', fill: '#e1e4e8', fontWeight: 600 }}
              />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
};

function skeletonLine(w: number, short?: boolean): React.CSSProperties {
  return {
    width: `${w}px`,
    height: short ? '10px' : '14px',
    borderRadius: '4px',
    marginBottom: short ? '12px' : undefined,
    background: 'linear-gradient(90deg, #21262d 25%, #30363d 50%, #21262d 75%)',
    backgroundSize: '200% 100%',
    animation: 'shimmer 1.5s infinite',
  };
}

const styles: Record<string, React.CSSProperties> = {
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  cardTitle: {
    fontSize: '14px',
    fontWeight: 500,
    color: '#8b949e',
    textTransform: 'uppercase',
    letterSpacing: '0.5px',
  },
  cardSubtitle: {
    fontSize: '11px',
    color: '#484f58',
    marginBottom: '8px',
  },
  chartWrapper: {
    width: '100%',
  },
  skeletonChart: {
    width: '100%',
    height: '240px',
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
    height: '200px',
    color: '#8b949e',
    fontSize: '14px',
  },
};

export default CardinalityChart;
