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
  Legend,
} from 'recharts';

type Interval = '24h' | '7d' | '30d';

type StageKey = 'created' | 'picked_up' | 'in_transit' | 'out_for_delivery' | 'delivered';

interface CourierFunnel {
  courier: string;
  created: number;
  picked_up: number;
  in_transit: number;
  out_for_delivery: number;
  delivered: number;
}

interface FunnelChartProps {
  refreshEnabled: boolean;
}

const INTERVALS: { key: Interval; label: string }[] = [
  { key: '24h', label: '24h' },
  { key: '7d', label: '7d' },
  { key: '30d', label: '30d' },
];

const STAGE_COLORS: Record<StageKey, string> = {
  created: '#93c5fd',
  picked_up: '#60a5fa',
  in_transit: '#2dd4bf',
  out_for_delivery: '#fb923c',
  delivered: '#22c55e',
};

const STAGE_LABELS: Record<StageKey, string> = {
  created: 'Created',
  picked_up: 'Picked Up',
  in_transit: 'In Transit',
  out_for_delivery: 'Out for Delivery',
  delivered: 'Delivered',
};

const STAGE_ORDER: StageKey[] = [
  'created',
  'picked_up',
  'in_transit',
  'out_for_delivery',
  'delivered',
];

const FunnelChart: FC<FunnelChartProps> = ({ refreshEnabled }) => {
  const [data, setData] = useState<CourierFunnel[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [interval, setInterval_] = useState<Interval>('30d');

  const fetchData = useCallback(async (iv: Interval): Promise<void> => {
    try {
      const res = await fetch(`/api/funnel?interval=${iv}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { data: CourierFunnel[] };
      setData(json.data ?? []);
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to fetch funnel data');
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
        <div style={skeletonLine(100)} />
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
          <span style={styles.cardTitle}>Courier Funnel</span>
          <div style={styles.selectorGroup}>
            {INTERVALS.map((iv) => (
              <button
                key={iv.key}
                onClick={() => setInterval_(iv.key)}
                style={interval === iv.key ? styles.selectorBtnActive : styles.selectorBtn}
              >
                {iv.label}
              </button>
            ))}
          </div>
        </div>
        <div style={styles.emptyBox}>
          <span>No funnel data available for this interval.</span>
        </div>
      </div>
    );
  }

  return (
    <div className="card" style={styles.card}>
      <div style={styles.selectorRow}>
        <span style={styles.cardTitle}>Courier Funnel</span>
        <div style={styles.selectorGroup}>
          {INTERVALS.map((iv) => (
            <button
              key={iv.key}
              onClick={() => setInterval_(iv.key)}
              style={interval === iv.key ? styles.selectorBtnActive : styles.selectorBtn}
            >
              {iv.label}
            </button>
          ))}
        </div>
      </div>

      <div style={styles.chartWrapper}>
        <ResponsiveContainer width="100%" height={280}>
          <BarChart
            data={data}
            layout="vertical"
            margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
            barCategoryGap="20%"
          >
            <CartesianGrid strokeDasharray="3 3" stroke="#21262d" horizontal={false} />
            <XAxis
              type="number"
              tick={{ fontSize: 11, fill: '#8b949e' }}
              axisLine={{ stroke: '#21262d' }}
              tickLine={false}
            />
            <YAxis
              type="category"
              dataKey="courier"
              tick={{ fontSize: 12, fill: '#e1e4e8' }}
              axisLine={false}
              tickLine={false}
              width={100}
            />
            <Tooltip
              contentStyle={{
                backgroundColor: '#161b22',
                border: '1px solid #30363d',
                borderRadius: '6px',
                fontSize: '13px',
                color: '#e1e4e8',
              }}
              formatter={(value: number, name: string) => [
                value.toLocaleString(),
                STAGE_LABELS[name as StageKey] ?? name,
              ]}
            />
            <Legend
              wrapperStyle={{ fontSize: '12px', color: '#8b949e', paddingTop: '8px' }}
              formatter={(value: string) => STAGE_LABELS[value as StageKey] ?? value}
            />
            {STAGE_ORDER.map((stage) => (
              <Bar
                key={stage}
                dataKey={stage}
                stackId="funnel"
                fill={STAGE_COLORS[stage]}
                name={stage}
                radius={stage === 'delivered' ? [0, 4, 4, 0] : [0, 0, 0, 0]}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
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

export default FunnelChart;
