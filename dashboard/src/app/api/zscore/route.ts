import { clickhouse } from '@/lib/clickhouse';

// ── Z-Score API: Rolling anomaly detection ────────────────────────────────
// Purpose: Detect hours where package volume deviates abnormally from the
// rolling trend.  Used by the dashboard to render a chart with ±2σ and ±3σ
// reference bands (ReferenceArea components in Recharts).
//
// How it works:
//   z = (x − μ) / σ
//   Where μ = rolling mean over the lookback window,
//         σ = rolling population stddev over the lookback window.
//
// Interpretation:
//   |z| ≤ 1   → within one standard deviation (normal)
//   1 < |z| ≤ 2 → mild deviation (still common)
//   2 < |z| ≤ 3 → significant anomaly (p < 0.05, ≈5% chance random)
//   |z| > 3     → extreme anomaly (p < 0.003, ≈0.3% chance random)
//
// Dashboard bands: ±2σ (orange warning) and ±3σ (red alert).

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

    // Max lookback = 8760 hours = 365 days.  Beyond that the rolling
    // window becomes unwieldy and the z-score loses responsiveness to
    // recent trends (it would represent the ~yearly average, masking
    // seasonal or daily patterns).
    if (!Number.isInteger(lookback) || lookback < 1 || lookback > 8760) {
      return Response.json(
        { error: 'Invalid lookback. Must be an integer between 1 and 8760' },
        { status: 400 },
      );
    }

    const rows = await clickhouse.query<ZScoreRow>(
      `
      -- ── CTE 1: Raw hourly aggregation ─────────────────────────────────
      -- Reduces the packages table to one row per hour with a count of
      -- package events in that hour.  This is our "signal" — the raw
      -- time series we want to scan for anomalies.
      WITH hourly AS (
        SELECT
          toStartOfHour(updated_at) AS hour,
          count() AS pkg_count
        FROM logistics.packages FINAL
        WHERE _deleted = 0 AND updated_at >= now() - INTERVAL {lookback} HOUR
        GROUP BY hour
      ),

      -- ── CTE 2: Rolling window statistics ──────────────────────────────
      -- For each hour, compute μ (mean) and σ (stddev) over the PREVIOUS
      -- N hours.  Key design choices:
      --
      --   avg() OVER (ORDER BY hour ROWS BETWEEN N PRECEDING AND 1 PRECEDING)
      --   stddevPop() OVER (ORDER BY hour ROWS BETWEEN N PRECEDING AND 1 PRECEDING)
      --
      --   1. ROWS BETWEEN ... AND 1 PRECEDING: intentionally EXCLUDES the
      --      current row from the rolling window.  If we included the current
      --      hour, an extreme spike would inflate σ, making the z-score
      --      smaller and masking the anomaly.  Excluding it means the current
      --      point is compared against the preceding trend — a true "did
      --      this hour deviate?" test.
      --
      --   2. N PRECEDING: the user-configurable lookback (default 168 = 7 days).
      --      A 168-hour (1 week) window smooths out daily cycles while still
      --      capturing weekly seasonality.  Shorter windows react faster to
      --      change but are noisier; longer windows are smoother but less
      --      responsive.
      --
      --   3. stddevPop vs stddevSamp: stddevPop divides by N (population
      --      stddev), which is appropriate here because we're describing the
      --      known window, not estimating a larger population.
      --
      --   4. ORDER BY hour: the window slides in chronological order so the
      --      N PRECEDING rows are the immediately prior hours, not random rows.
      windowed AS (
        SELECT
          hour, pkg_count,
          avg(pkg_count) OVER (ORDER BY hour ROWS BETWEEN {lookback} PRECEDING AND 1 PRECEDING) AS mean,
          stddevPop(pkg_count) OVER (ORDER BY hour ROWS BETWEEN {lookback} PRECEDING AND 1 PRECEDING) AS stddev
        FROM hourly
      )

      SELECT
        hour, pkg_count,
        -- z = (x − μ) / σ — standard score formula.
        --
        -- The if(stddev = 0, 1, stddev) guard prevents division by zero:
        -- when all values in the rolling window are identical (σ = 0),
        -- the z-score is undefined.  Dividing by 1 instead gives:
        --   z = (x − μ) for σ=0 case
        -- which is still informative (positive = above constant baseline,
        -- negative = below it).  For a production system you might instead
        -- return NULL and handle it in the frontend.
        -- round(..., 2) keeps the display tidy.
        round((pkg_count - mean) / if(stddev = 0, 1, stddev), 2) AS z_score
      FROM windowed
      -- Filter out the first N rows where mean/stddev are NULL (not enough
      -- preceding data to form a window).  This also handles the edge case
      -- where a new deployment has fewer than N hours of history.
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
