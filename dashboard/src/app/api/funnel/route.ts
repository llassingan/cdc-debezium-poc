import { clickhouse } from '@/lib/clickhouse';

// ── Funnel API: Package lifecycle conversion per courier ──────────────────
// Purpose: Show how many packages reach each status stage, broken down by
// courier company.  A funnel chart visualizes the drop-off at each step.
// Key ClickHouse feature: windowFunnel — an ordered-sequence matching
// function that counts how far each package progressed through a chain of
// events within a sliding time window.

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

    // Two-level GROUP BY: inner query computes per-package funnel step,
    // outer query aggregates to per-courier summary.
    const rows = await clickhouse.query<FunnelRow>(
      `
      SELECT
        courier_name,
        count() AS total,

        -- Cumulative counts using countIf(funnel_step >= N):
        -- A package that reached step 5 (delivered) also counts toward
        -- steps 4, 3, 2, 1 — hence >= rather than ==.
        -- This gives the classic funnel shape: each stage is a subset of
        -- the previous one (created ≥ picked_up ≥ in_transit ≥ ... ≥ delivered).
        countIf(funnel_step >= 1) AS created,
        countIf(funnel_step >= 2) AS picked_up,
        countIf(funnel_step >= 3) AS in_transit,
        countIf(funnel_step >= 4) AS out_for_delivery,
        countIf(funnel_step >= 5) AS delivered
      FROM (
        -- ── Inner subquery: compute funnel_step per (tracking_number, courier_name) ──
        SELECT
          tracking_number,
          courier_name,
          -- windowFunnel(time_window)(timestamp_column, cond_1, cond_2, ..., cond_N):
          -- Slides a window of 'time_window' microseconds across the ordered
          -- rows within each GROUP BY partition.  Returns the maximum number
          -- of consecutive conditions matched IN ORDER within any window.
          --
          -- For example, if a package has events at times T1 < T2 < T3 < T4 < T5
          -- and all match created→picked_up→in_transit→out_for_delivery→delivered
          -- within 24h, funnel_step = 5.  If it only reached picked_up within
          -- the window, funnel_step = 2.  If the order is wrong (e.g. delivered
          -- before picked_up), the chain breaks at the mismatched step.
          --
          -- 86400000000 microseconds = 24 * 60 * 60 * 1_000_000 = 1 day.
          -- This is the max allowed gap between the first and last matched
          -- event.  A package that takes >24h to progress will get a lower
          -- funnel_step.  Tune this window to match your SLA expectations.
          windowFunnel(86400000000)(updated_at,
            -- Step 1: Package record created
            status = 'created',
            -- Step 2: Courier picked up the package
            status = 'picked_up',
            -- Step 3: Package is in transit
            status = 'in_transit',
            -- Step 4: Out for delivery (final mile)
            status = 'out_for_delivery',
            -- Step 5: Successfully delivered
            status = 'delivered'
          ) AS funnel_step
        FROM logistics.packages FINAL
        WHERE _deleted = 0 AND updated_at >= now() - INTERVAL {interval}
        -- Group by tracking_number AND courier_name because a package
        -- can only be with one courier at a time, but we want to see
        -- per-courier funnel performance.  The courier_name partition
        -- ensures we don't mix events from different couriers for the
        -- same tracking_number (though that shouldn't happen in normal ops).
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
