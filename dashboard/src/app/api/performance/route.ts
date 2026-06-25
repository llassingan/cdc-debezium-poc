import { clickhouse } from '@/lib/clickhouse';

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
        event_time,
        query_duration_ms,
        formatReadableSize(memory_usage) AS memory,
        read_rows,
        left(query, 200) AS query_preview
      FROM system.query_log
      WHERE event_time >= now() - INTERVAL 1 HOUR
        AND type = 'QueryFinish' AND query_kind = 'Select'
      ORDER BY query_duration_ms DESC
      LIMIT 20
    `);

    return Response.json(rows);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ error: message }, { status: 500 });
  }
}
