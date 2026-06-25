'use client';

import { useState, useEffect, useCallback, type FC } from 'react';

interface PerformanceQuery {
  time: string;
  durationMs: number;
  memoryBytes: number;
  rowsRead: number;
  queryPreview: string;
}

interface PerformancePanelProps {
  refreshEnabled: boolean;
}

const formatMemory = (bytes: number): string => {
  if (bytes >= 1_073_741_824) return `${(bytes / 1_073_741_824).toFixed(1)} GB`;
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  if (bytes >= 1_024) return `${(bytes / 1_024).toFixed(1)} KB`;
  return `${bytes} B`;
};

const formatRows = (n: number): string => {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
};

const formatTime = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
};

const durationClass = (ms: number): React.CSSProperties => {
  if (ms < 100) return { color: '#22c55e' };
  if (ms < 1000) return { color: '#f59e0b' };
  return { color: '#ef4444' };
};

const SKELETON_ROWS = Array.from<undefined>({ length: 5 });

const PerformancePanel: FC<PerformancePanelProps> = ({ refreshEnabled }) => {
  const [data, setData] = useState<PerformanceQuery[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async (): Promise<void> => {
    try {
      const res = await fetch('/api/performance');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { data: PerformanceQuery[] };
      setData(json.data ?? []);
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to fetch performance data');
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

  return (
    <div className="card" style={styles.card}>
      <span style={styles.cardTitle}>Recent ClickHouse Queries</span>

      <div style={styles.tableWrapper}>
        <table style={styles.table}>
          <thead>
            <tr>
              <th style={styles.th}>Time</th>
              <th style={styles.th}>Duration</th>
              <th style={styles.th}>Memory</th>
              <th style={styles.th}>Rows Read</th>
              <th style={styles.th}>Query Preview</th>
            </tr>
          </thead>

          <tbody>
            {loading &&
              SKELETON_ROWS.map((_, i) => (
                <tr key={`skel-${i}`} style={i % 2 === 0 ? styles.trEven : styles.trOdd}>
                  <td style={styles.td}><div style={skel(60)} /></td>
                  <td style={styles.td}><div style={skel(50)} /></td>
                  <td style={styles.td}><div style={skel(50)} /></td>
                  <td style={styles.td}><div style={skel(40)} /></td>
                  <td style={styles.td}><div style={skel(180)} /></td>
                </tr>
              ))}

            {!loading &&
              error === null &&
              data.length === 0 && (
                <tr>
                  <td colSpan={5} style={styles.emptyCell}>
                    No recent queries available.
                  </td>
                </tr>
              )}

            {!loading &&
              error === null &&
              data.map((row, i) => (
                <tr key={`row-${i}`} style={i % 2 === 0 ? styles.trEven : styles.trOdd}>
                  <td style={styles.td}>{formatTime(row.time)}</td>
                  <td style={{ ...styles.td, ...durationClass(row.durationMs) }}>
                    {row.durationMs.toFixed(1)} ms
                  </td>
                  <td style={styles.td}>{formatMemory(row.memoryBytes)}</td>
                  <td style={styles.td}>{formatRows(row.rowsRead)}</td>
                  <td style={{ ...styles.td, ...styles.queryCell }}>
                    <code style={styles.queryCode}>{row.queryPreview}</code>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>

      {error !== null && (
        <div style={styles.errorBox}>
          <span>⚠️</span>
          <span style={styles.errorText}>{error}</span>
        </div>
      )}
    </div>
  );
};

function skel(w: number): React.CSSProperties {
  return {
    width: `${w}px`,
    height: '12px',
    borderRadius: '3px',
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
    marginBottom: '4px',
  },
  tableWrapper: {
    overflowX: 'auto',
    borderRadius: '6px',
    border: '1px solid #21262d',
  },
  table: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: '13px',
    minWidth: '640px',
  },
  th: {
    padding: '10px 12px',
    textAlign: 'left',
    fontWeight: 600,
    fontSize: '11px',
    color: '#8b949e',
    textTransform: 'uppercase',
    letterSpacing: '0.5px',
    borderBottom: '1px solid #30363d',
    whiteSpace: 'nowrap',
  },
  td: {
    padding: '10px 12px',
    color: '#e1e4e8',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
  trEven: {
    backgroundColor: 'transparent',
  },
  trOdd: {
    backgroundColor: 'rgba(48, 54, 61, 0.2)',
  },
  queryCell: {
    maxWidth: '320px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  queryCode: {
    fontFamily: "'SF Mono', 'Fira Code', 'Fira Mono', Menlo, Consolas, monospace",
    fontSize: '12px',
    color: '#8b949e',
  },
  emptyCell: {
    padding: '24px 12px',
    textAlign: 'center',
    color: '#8b949e',
    fontSize: '14px',
  },
  errorBox: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    padding: '8px 0',
  },
  errorText: {
    fontSize: '14px',
    color: '#f87171',
  },
};

export default PerformancePanel;
