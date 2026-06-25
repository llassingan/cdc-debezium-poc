import { clickhouse } from '@/lib/clickhouse';

// ── Performance API: Query execution monitoring ───────────────────────────
// Purpose: Expose the slowest SELECT queries from the last hour for the
// dashboard's performance monitoring panel.  This is a self-referential
// monitoring endpoint — it queries ClickHouse's own query_log to surface
// how the analytics queries themselves are performing.
//
// Key ClickHouse feature: system.query_log — a MergeTree table that
// ClickHouse automatically populates with metadata about EVERY query
// executed on the server.  It's the equivalent of PostgreSQL's
// pg_stat_statements or MySQL's slow_query_log, but built-in and always on
// (requires log_queries=1 in config, which is default).

interface PerformanceRow {
  event_time: string;
  query_duration_ms: number;
  memory: string;
  read_rows: number;
  query_preview: string;
}

export async function GET(): Promise<Response> {
  try {
    const rows = await clickhouse.query<PerformanceRow>(`
      SELECT
        -- event_time: timestamp when the query finished.
        -- system.query_log records BOTH start and finish events (type='QueryStart'
        -- and type='QueryFinish'), but we only read the finish events to get
        -- final metrics (duration, memory, rows).
        event_time,

        -- query_duration_ms: wall-clock duration in milliseconds.
        -- This is the primary KPI for performance monitoring — we rank by it DESC.
        query_duration_ms,

        -- formatReadableSize(memory_usage): converts raw bytes (e.g. 1048576)
        -- to human-readable form like "1.00 MiB".  Much easier to scan in a
        -- dashboard table than raw integers.  Similar to pg_size_pretty() in
        -- PostgreSQL.
        formatReadableSize(memory_usage) AS memory,

        -- read_rows: how many rows ClickHouse scanned to answer the query.
        -- High read_rows + low result rows = missing or ineffective
        -- primary/partition key pruning.  A key tuning metric.
        read_rows,

        -- left(query, 200): truncates the SQL text to the first 200 characters.
        -- Full queries can be enormous (multi-line CTEs, long column lists);
        -- 200 chars gives enough context to identify the query without
        -- overwhelming the dashboard table cell.
        left(query, 200) AS query_preview
      FROM system.query_log

      WHERE event_time >= now() - INTERVAL 1 HOUR
        -- Only completed queries: 'QueryFinish' carries the final runtime
        -- stats.  'QueryStart' entries would show duration=0 since they
        -- haven't finished yet.
        AND type = 'QueryFinish'
        -- Only SELECT queries: INSERTs from the Kafka ingestion pipeline
        -- would otherwise flood the list, hiding the analytical queries
        -- we actually care about monitoring.
        AND query_kind = 'Select'

      ORDER BY query_duration_ms DESC
      LIMIT 20
      -- ^^^ Top 20 slowest queries.  For production monitoring you might
      -- add a HAVING query_duration_ms > threshold to only surface outliers.
    `);

    return Response.json(rows);
  } catch (error) {
    // If the ClickHouse user lacks permissions on system.query_log,
    // this endpoint will fail with an access-denied error.  The dashboard
    // accounts for this with an error state.  In production, grant SELECT
    // on system.query_log to the analytics user.
    const message =
      error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ error: message }, { status: 500 });
  }
}
