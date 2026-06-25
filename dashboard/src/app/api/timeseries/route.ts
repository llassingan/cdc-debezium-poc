import { clickhouse } from '@/lib/clickhouse';

interface TimeseriesRow {
  hour: string;
  deliveries: number;
}

const ALLOWED_INTERVALS = new Set(['24h', '7d', '30d']);

export async function GET(request: Request): Promise<Response> {
  try {
    const { searchParams } = new URL(request.url);
    const rawInterval = searchParams.get('interval') ?? '7d';

    if (!ALLOWED_INTERVALS.has(rawInterval)) {
      return Response.json(
        { error: 'Invalid interval. Allowed: 24h, 7d, 30d' },
        { status: 400 },
      );
    }

    const rows = await clickhouse.query<TimeseriesRow>(
      `
      SELECT
        toStartOfHour(updated_at) AS hour,
        count() AS deliveries
      FROM logistics.packages FINAL
      WHERE _deleted = 0 AND status = 'delivered'
        AND updated_at >= now() - INTERVAL {interval}
      GROUP BY hour
      ORDER BY hour ASC
      WITH FILL
      FROM toStartOfHour(now() - INTERVAL {interval})
      TO toStartOfHour(now())
      STEP INTERVAL 1 HOUR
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
