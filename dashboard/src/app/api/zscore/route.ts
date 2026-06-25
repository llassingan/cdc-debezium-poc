import { clickhouse } from '@/lib/clickhouse';

interface ZScoreRow {
  hour: string;
  pkg_count: number;
  z_score: number;
}

export async function GET(request: Request): Promise<Response> {
  try {
    const { searchParams } = new URL(request.url);
    const rawLookback = searchParams.get('lookback') ?? '168';

    const lookback = parseInt(rawLookback, 10);

    if (!Number.isInteger(lookback) || lookback < 1 || lookback > 8760) {
      return Response.json(
        { error: 'Invalid lookback. Must be an integer between 1 and 8760' },
        { status: 400 },
      );
    }

    const rows = await clickhouse.query<ZScoreRow>(
      `
      WITH hourly AS (
        SELECT
          toStartOfHour(updated_at) AS hour,
          count() AS pkg_count
        FROM logistics.packages FINAL
        WHERE _deleted = 0 AND updated_at >= now() - INTERVAL {lookback} HOUR
        GROUP BY hour
      ),
      windowed AS (
        SELECT
          hour, pkg_count,
          avg(pkg_count) OVER (ORDER BY hour ROWS BETWEEN {lookback} PRECEDING AND 1 PRECEDING) AS mean,
          stddevPop(pkg_count) OVER (ORDER BY hour ROWS BETWEEN {lookback} PRECEDING AND 1 PRECEDING) AS stddev
        FROM hourly
      )
      SELECT
        hour, pkg_count,
        round((pkg_count - mean) / if(stddev = 0, 1, stddev), 2) AS z_score
      FROM windowed
      WHERE stddev IS NOT NULL
      ORDER BY hour DESC
      LIMIT 100
      `,
      { params: { lookback } },
    );

    return Response.json(rows);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ error: message }, { status: 500 });
  }
}
