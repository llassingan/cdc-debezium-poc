import { clickhouse } from '@/lib/clickhouse';

interface FunnelRow {
  courier_name: string;
  total: number;
  created: number;
  picked_up: number;
  in_transit: number;
  out_for_delivery: number;
  delivered: number;
}

const ALLOWED_INTERVALS = new Set(['24h', '7d', '30d']);

export async function GET(request: Request): Promise<Response> {
  try {
    const { searchParams } = new URL(request.url);
    const rawInterval = searchParams.get('interval') ?? '30d';

    if (!ALLOWED_INTERVALS.has(rawInterval)) {
      return Response.json(
        { error: 'Invalid interval. Allowed: 24h, 7d, 30d' },
        { status: 400 },
      );
    }

    const rows = await clickhouse.query<FunnelRow>(
      `
      SELECT
        courier_name,
        count() AS total,
        countIf(funnel_step >= 1) AS created,
        countIf(funnel_step >= 2) AS picked_up,
        countIf(funnel_step >= 3) AS in_transit,
        countIf(funnel_step >= 4) AS out_for_delivery,
        countIf(funnel_step >= 5) AS delivered
      FROM (
        SELECT
          tracking_number,
          courier_name,
          windowFunnel(86400000000)(updated_at,
            status = 'created',
            status = 'picked_up',
            status = 'in_transit',
            status = 'out_for_delivery',
            status = 'delivered'
          ) AS funnel_step
        FROM logistics.packages FINAL
        WHERE _deleted = 0 AND updated_at >= now() - INTERVAL {interval}
        GROUP BY tracking_number, courier_name
      )
      GROUP BY courier_name
      ORDER BY delivered DESC
      `,
      { params: { interval: rawInterval } },
    );

    return Response.json(rows);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ error: message }, { status: 500 });
  }
}
