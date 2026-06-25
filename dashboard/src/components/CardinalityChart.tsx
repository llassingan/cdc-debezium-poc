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

interface CardinalityData {
  uniqueTrackers: number;
  activeCouriers: number;
  totalCities: number;
  deliveredToday: number;
}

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
      <span style={styles.cardSubtitle}>HLL estimates (approximate)</span>

      <div style={styles.chartWrapper}>
        <ResponsiveContainer width="100%" height={240}>
          <BarChart
            data={chartData}
            margin={{ top: 28, right: 8, left: -16, bottom: 0 }}
            barSize={48}
          >
            <CartesianGrid strokeDasharray="3 3" stroke="#21262d" vertical={false} />
            <XAxis
              dataKey="name"
              tick={{ fontSize: 11, fill: '#8b949e' }}
              axisLine={{ stroke: '#21262d' }}
              tickLine={false}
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
              formatter={(value: number) => [value.toLocaleString(), 'HLL Estimate']}
              labelFormatter={(label: string) => label.replace('\n', ' ')}
            />
            <Bar dataKey="value" radius={[4, 4, 0, 0]} maxBarSize={64}>
              {chartData.map((entry, idx) => (
                <Cell key={`cell-${idx}`} fill={entry.color} />
              ))}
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
