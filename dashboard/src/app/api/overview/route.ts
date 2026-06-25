import { clickhouse } from '@/lib/clickhouse';

interface OverviewMetrics {
  total_packages: number;
  in_transit: number;
  delivered: number;
  avg_weight_g: number;
  avg_delivery_hours: number;
}

export async function GET(): Promise<Response> {
  try {
    const rows = await clickhouse.query<OverviewMetrics>(`
      SELECT
        countIf(_deleted = 0)                                   AS total_packages,
        countIf(status = 'in_transit' AND _deleted = 0)         AS in_transit,
        countIf(status = 'delivered' AND _deleted = 0)          AS delivered,
        round(avgIf(weight_g, _deleted = 0), 1)                 AS avg_weight_g,
        round(avg(dateDiff('hour', created_at, updated_at)))    AS avg_delivery_hours
      FROM logistics.packages FINAL
    `);

    return Response.json(rows[0] ?? null);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ error: message }, { status: 500 });
  }
}
