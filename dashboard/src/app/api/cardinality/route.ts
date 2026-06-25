import { clickhouse } from '@/lib/clickhouse';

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
        uniqCombined(tracking_number) AS unique_trackers,
        uniqCombined(courier_id) AS active_couriers,
        uniqCombined(sender_city) + uniqCombined(receiver_city) AS total_cities,
        countIf(status = 'delivered' AND _deleted = 0) AS delivered_today
      FROM logistics.packages FINAL
      WHERE updated_at >= today()
    `);

    return Response.json(rows[0] ?? null);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ error: message }, { status: 500 });
  }
}
