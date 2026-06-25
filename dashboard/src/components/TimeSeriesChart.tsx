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

type Interval = '24h' | '7d' | '30d';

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
  const [interval, setInterval_] = useState<Interval>('7d');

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

  useEffect(() => {
    if (!refreshEnabled) return;
    const id = setInterval(() => {
      fetchData(interval);
    }, 5000);
    return (): void => clearInterval(id);
  }, [refreshEnabled, interval, fetchData]);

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
          <AreaChart data={data} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
            <defs>
              <linearGradient id="colorCount" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#6366f1" stopOpacity={0.35} />
                <stop offset="100%" stopColor="#6366f1" stopOpacity={0.02} />
              </linearGradient>
            </defs>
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
              tick={{ fontSize: 11, fill: '#8b949e' }}
              axisLine={false}
              tickLine={false}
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
