import { clickhouse } from '@/lib/clickhouse';

// ── Overview API: Global KPI metrics ──────────────────────────────────────
// Purpose: Expose high-level summary stats for the dashboard KPI cards.
// Data source: logistics.packages, a ReplacingMergeTree table that
// accumulates CDC updates (INSERTs for new packages, INSERTed rows with
// higher _version for updates, INSERTed rows with _deleted=1 for deletes).
// Because ReplacingMergeTree deduplication is lazy/background, every query
// MUST use FINAL to force on-the-fly merge at read time.

interface OverviewMetrics {
  total_packages: number;
  in_transit: number;
  delivered: number;
  avg_weight_g: number;
  avg_delivery_hours: number;
}

export async function GET(): Promise<Response> {
  try {
    // Single-row aggregate query — returns one KPI snapshot.
    // Uses FINAL to guarantee that _deleted flag and the latest _version
    // win across all duplicate rows (dedup happens at query time).
    const rows = await clickhouse.query<OverviewMetrics>(`
      SELECT
        -- countIf(COND) ≡ count() + WHERE COND — but computed in a single
        -- aggregate pass.  Much more efficient than a subquery with WHERE,
        -- and lets us compute multiple conditional counts in one scan.
        -- Here _deleted = 0 filters out soft-deleted package rows so we
        -- only count "live" packages.
        countIf(_deleted = 0)                                   AS total_packages,

        -- Compound condition: both status + _deleted check in ONE pass.
        -- Without countIf you'd need WHERE status = 'in_transit' AND _deleted = 0
        -- in a separate subquery — 3x the scans for 3 KPIs.
        countIf(status = 'in_transit' AND _deleted = 0)         AS in_transit,
        countIf(status = 'delivered' AND _deleted = 0)          AS delivered,

        -- avgIf(VALUE, COND): averages VALUE only for rows matching COND.
        -- Same one-pass pattern as countIf — no subquery needed.
        -- round(x, 1) clips to one decimal place for clean display.
        round(avgIf(weight_g, _deleted = 0), 1)                 AS avg_weight_g,

        -- dateDiff('hour', created_at, updated_at): ClickHouse built-in
        -- that returns elapsed hours as an integer.  We average across
        -- all packages to find the mean delivery time.  Using 'hour' unit
        -- gives human-readable hours rather than seconds or days.
        -- NOTE: this is a rough metric — packages that are not yet delivered
        -- will have a partial elapsed time.  For exact delivered-only time
        -- you'd add WHERE status = 'delivered'.
        round(avg(dateDiff('hour', created_at, updated_at)))    AS avg_delivery_hours

      FROM logistics.packages FINAL
      -- ^^^ The FINAL modifier forces ClickHouse to merge all duplicate
      -- rows (by sorting key) at query time, applying the ReplacingMergeTree
      -- dedup rules: latest _version wins; if _deleted=1 on the winner,
      -- the row is excluded.  Without FINAL you could double-count updated
      -- packages (old + new version both visible) and include soft-deleted
      -- rows.
    `);

    // One row expected — extract it, or return null for empty DB.
    return Response.json(rows[0] ?? null);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ error: message }, { status: 500 });
  }
}
