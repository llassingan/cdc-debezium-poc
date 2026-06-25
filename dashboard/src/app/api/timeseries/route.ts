import { clickhouse } from '@/lib/clickhouse';

// ── Timeseries API: Hourly delivery counts with zero-fill ─────────────────
// Purpose: Feed the time-series chart with evenly-spaced data points.
// Key ClickHouse feature: WITH FILL — fills missing GROUP BY buckets with
// synthetic zero rows so the chart has no gaps when a particular hour had
// zero deliveries.  Without FILL, missing hours would simply not appear
// in the result set, causing Recharts to connect non-adjacent points and
// visually misrepresent the data.

interface TimeseriesRow {
  hour: string;
  deliveries: number;
}

// Whitelist-validated interval parameter: prevents SQL injection since
// the interval string is interpolated, not parameterized.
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
        -- toStartOfHour(x): truncates a DateTime to the top of its hour.
        -- This is the base bucketing function — groups all deliveries within
        -- the same hour into one row.  ClickHouse provides equivalents for
        -- other resolutions: toStartOfDay(), toStartOfMinute(), etc.
        -- Using the function BOTH in SELECT and in GROUP BY ensures the
        -- same truncated value is used for output and aggregation.
        toStartOfHour(updated_at) AS hour,
        count() AS deliveries
      FROM logistics.packages FINAL
      WHERE _deleted = 0 AND status = 'delivered'
        AND updated_at >= now() - INTERVAL {interval}
      GROUP BY hour
      ORDER BY hour ASC

      -- ─── WITH FILL: The star of this endpoint ──────────────────────────
      -- Normally, GROUP BY only produces rows for buckets that have data.
      -- WITH FILL tells ClickHouse to generate synthetic rows for every
      -- bucket in the range, whether data exists or not.  Missing buckets
      -- get count() = 0 (or NULL for other aggregates, unless you specify
      -- FILL defaults).
      --
      -- Syntax breakdown:
      --   FROM <start>   — the first bucket to output (end of interval)
      --   TO   <end>     — the last bucket to output (current hour)
      --   STEP INTERVAL 1 HOUR — the stride between consecutive buckets
      --
      -- ClickHouse walks: FROM → FROM+STEP → FROM+2*STEP → ... → TO
      -- For each step it either emits the real GROUP BY row (if one exists)
      -- or a synthetic row with count()=0.
      --
      -- Without WITH FILL: chart would show disconnected segments for
      -- inactive hours (e.g. overnight gaps).  The Recharts line chart
      -- would draw a straight line from midnight to 6am, falsely implying
      -- a continuous trend.  WITH FILL makes the gap explicit: zero.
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
