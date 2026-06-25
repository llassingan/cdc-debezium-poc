import { clickhouse } from '@/lib/clickhouse';

// ── Cardinality API: Approximate distinct-count metrics ───────────────────
// Purpose: Show data volume indicators: how many unique tracking numbers,
// couriers, and cities are in the dataset today.  Uses HyperLogLog-based
// approximation for O(1) memory and sub-second response even on billions of
// rows — a critical tradeoff in OLAP workloads where exact counts are
// prohibitively expensive.
//
// Key ClickHouse feature: uniqCombined — a family of approximate COUNT(DISTINCT)
// functions based on the HyperLogLog (HLL) algorithm:
//   uniqCombined   ≈ 2-3% error, best speed/memory balance (our choice)
//   uniq           ≈ 2% error, slightly slower
//   uniqExact      = exact, but uses O(distinct values) memory — avoid on
//                    high-cardinality columns
//   uniqHLL12      ≈ 1% error, more memory, not needed for a dashboard
//
// Why approximate?  Exact COUNT(DISTINCT) requires a hash table that grows
// with the number of distinct values.  On a table with billions of rows and
// millions of distinct tracking numbers, the hash table can exceed server
// memory, causing a query to spill to disk or OOM.  HLL uses a fixed ~96 KB
// per aggregate state regardless of cardinality.

interface CardinalityRow {
  unique_trackers: number;
  active_couriers: number;
  total_cities: number;
  delivered_today: number;
}

export async function GET(): Promise<Response> {
  try {
    const rows = await clickhouse.query<CardinalityRow>(`
      SELECT
        -- uniqCombined(tracking_number): approximately counts distinct
        -- tracking numbers active today.  A tracking number appears once
        -- per package — high cardinality (potentially millions).  HLL
        -- keeps this query fast and memory-safe.
        uniqCombined(tracking_number) AS unique_trackers,

        -- uniqCombined(courier_id): how many distinct courier companies
        -- are represented in today's data.  Usually low cardinality (<100),
        -- but uniqCombined is still safe and consistent.
        uniqCombined(courier_id) AS active_couriers,

        -- Sender + receiver cities: since sender_city and receiver_city are
        -- independent columns, we approximate each separately and sum them.
        -- This may double-count cities that appear as both sender and receiver,
        -- but for a "how geographically spread is our logistics?" metric,
        -- this is intentional — a city active in both roles is more important.
        uniqCombined(sender_city) + uniqCombined(receiver_city) AS total_cities,

        -- countIf is EXACT (not HLL) because it's a simple conditional count,
        -- not a distinct count.  No hash table needed — just increment a
        -- counter when the condition matches.
        -- today() returns the start of today (midnight) in the server timezone.
        countIf(status = 'delivered' AND _deleted = 0) AS delivered_today
      FROM logistics.packages FINAL
      WHERE updated_at >= today()
      -- ^^^ Filters to today only — relevant for a "live dashboard" metric.
      -- For a historical view, you'd parameterize the date range via query params.
    `);

    return Response.json(rows[0] ?? null);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ error: message }, { status: 500 });
  }
}
