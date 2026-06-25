// ── "use client" directive ─────────────────────────────────────────────────────
// This component uses useState/useEffect for data fetching and polling,
// plus dynamic style computation (durationClass) based on state.
'use client';

import { useState, useEffect, useCallback, type FC } from 'react';

// ── PerformanceQuery: rows from ClickHouse system.query_log ────────────────────
// clickhouse system.query_log is an internal system table that records every
// query executed. It's the equivalent of PostgreSQL's pg_stat_statements.
// Each row represents one query with its:
//   • time — when the query completed
//   • durationMs — wall-clock execution time (milliseconds)
//   • memoryBytes — peak memory consumption during execution
//   • rowsRead — number of rows scanned (not just returned — includes filtering)
//   • queryPreview — first 200 chars of the query text (truncated for display)
//
// Monitoring query_log is essential for CDC dashboards because it reveals:
//   • Are our ClickHouse queries getting slower over time? (duration trending)
//   • Are we reading too many rows per query? (rowsRead = full scans)
//   • Are there memory spikes that suggest unoptimized aggregations? (memoryBytes)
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

// ── Formatters for human-readable display ──────────────────────────────────────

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

// ── Duration color coding: green/yellow/red threshold system ──────────────────
// Color-coding query durations provides instant visual triage — the operator
// doesn't need to read numbers to spot slow queries:
//
//   🟢 Green  (< 100ms)   — Fast. Ideal for dashboard queries. No action needed.
//   🟠 Yellow (100ms-1s)  — Moderate. Worth monitoring. May indicate growing data.
//   🔴 Red    (> 1s)      — Slow. Needs investigation. Possible missing index,
//                            unoptimized JOIN, or just a complex aggregation.
//
// These thresholds are calibrated for a ClickHouse OLAP dashboard where most
// queries are aggregate (COUNT, AVG, windowFunnel). For a transactional system,
// the green threshold would be much lower (e.g., 10ms).
const durationClass = (ms: number): React.CSSProperties => {
  if (ms < 100) return { color: '#22c55e' };
  if (ms < 1000) return { color: '#f59e0b' };
  return { color: '#ef4444' };
};

// ── Skeleton rows: 5 placeholder rows while loading ───────────────────────────
// Using Array.from with length 5 creates a fixed number of skeleton rows that
// match the approximate row count of real data. This prevents layout jumping
// when the real data (which usually has ~5-15 rows) replaces the skeleton.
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
        {/*
          ── Why a table (not a chart) for performance data ──────────────────
          Query log data is tabular, not aggregate. Each row is an individual
          query event with multiple fields (time, duration, memory, rows, text).
          A chart would collapse this multi-dimensional data into a single axis,
          losing the ability to inspect individual queries.

          A table is superior because:
            • Each column is independently sortable/scannable
            • The query text column reveals WHAT query is slow
            • Color-coded durations create a "heat map" within table cells
            • Tables handle text content (queryPreview) naturally — charts don't

          overflowX: 'auto' on the wrapper enables horizontal scroll on narrow
          screens while keeping the table readable.
        */}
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
            {/*
              ── Skeleton rows ───────────────────────────────────────────────
              While loading, we render 5 skeleton rows that match the structure
              of real data rows. Each cell contains a shimmer line of the
              approximate width of the real content. This is more informative
              than a single spinner — it tells the user "a table is loading,
              here's how many rows to expect."
            */}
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

            {/*
              ── Empty state ─────────────────────────────────────────────────
              Shows when loading is complete but there's no data. This is
              different from the loading skeleton — it tells the user that
              the request succeeded but the result set is empty. This can
              happen if query_log is disabled or hasn't accumulated entries.
            */}
            {!loading &&
              error === null &&
              data.length === 0 && (
                <tr>
                  <td colSpan={5} style={styles.emptyCell}>
                    No recent queries available.
                  </td>
                </tr>
              )}

            {/*
              ── Data rows ───────────────────────────────────────────────────
              Each row represents one ClickHouse query. The alternating row
              colors (i % 2 === 0) create subtle zebra striping:
              • Even rows: transparent (card background shows through)
              • Odd rows: rgba(48,54,61, 0.2) — very subtle dark gray tint

              This alternation makes it easier to track a row horizontally
              across 5 columns without "losing your place." The contrast is
              intentionally low (0.2 opacity) to avoid overwhelming the
              color-coded duration column.
            */}
            {!loading &&
              error === null &&
              data.map((row, i) => (
                <tr key={`row-${i}`} style={i % 2 === 0 ? styles.trEven : styles.trOdd}>
                  <td style={styles.td}>{formatTime(row.time)}</td>
                  {/*
                    Duration column gets dynamic color via durationClass().
                    This is the only column where color carries meaning —
                    the other columns use neutral #e1e4e8 to avoid competing
                    for attention. The operator's eye should go to duration
                    first, then drill into the slow queries.
                  */}
                  <td style={{ ...styles.td, ...durationClass(row.durationMs) }}>
                    {row.durationMs.toFixed(1)} ms
                  </td>
                  <td style={styles.td}>{formatMemory(row.memoryBytes)}</td>
                  <td style={styles.td}>{formatRows(row.rowsRead)}</td>
                  {/*
                    Query preview: truncated with text-overflow: ellipsis.
                    Full query text can be hundreds of characters — showing it
                    all would break the table layout. The ellipsis signals
                    that there's more text, and the monospace font makes the
                    SQL snippet visually distinct from the data columns.
                  */}
                  <td style={{ ...styles.td, ...styles.queryCell }}>
                    <code style={styles.queryCode}>{row.queryPreview}</code>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>

      {/*
        ── Error state BELOW the table ───────────────────────────────────────
        Placed below (not replacing) the table section because even during
        errors, the table structure provides context. Showing an error inline
        with the card title preserves the visual hierarchy.
      */}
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
    // tabular-nums ensures all numbers align vertically — critical for a
    // table where users compare numeric values across rows.
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
  // ── Alternating row colors (zebra striping) ──────────────────────────────
  // Even rows are transparent, odd rows have a very subtle tint.
  // The opacity is deliberately low (0.2) so the duration color coding
  // remains the primary visual signal.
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
    // Monospace font stack for SQL snippets. SF Mono is the default on macOS,
    // Fira Code on Linux, with Menlo and Consolas as fallbacks.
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
