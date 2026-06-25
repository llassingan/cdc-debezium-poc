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
