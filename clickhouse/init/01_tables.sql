-- =============================================================================
-- CLICKHOUSE CDC INGESTION PIPELINE (Kafka Engine → MV → ReplacingMergeTree)
-- =============================================================================
--
-- ARCHITECTURE OVERVIEW:
--   PostgreSQL ─────CDC──▶ Kafka ───Kafka Engine──▶ Queue Table (ephemeral)
--    (OLTP)     (Debezium)  (topic)   (consumer)      ├── MV reads from queue
--                                                      ▼
--                                              Materialized View (transform)
--                                                      │
--                                                      ▼
--                                              ReplacingMergeTree (target)
--                                                 (deduplicated, queryable)
--
-- THREE-TIER PATTERN EXPLAINED:
--
-- Tier 1 — Kafka Engine Table (queue):
--   Acts as an ephemeral buffer. ClickHouse's Kafka Engine is NOT a durable
--   table — it's a "live view" of unconsumed Kafka offsets. When ClickHouse
--   processes a block of messages, it advances the consumer offset and the
--   queue table no longer holds those rows. You CANNOT query it as a normal
--   table after ingestion — it's always empty (or near-empty) because the MV
--   drains it continuously. Its SOLE purpose is to feed the Materialized View.
--
-- Tier 2 — Materialized View (transform bridge):
--   A continuously-running INSERT trigger. Every time the Kafka Engine flushes
--   a block of consumed rows, the MV's SELECT fires, transforms the raw
--   Debezium JSON payload into the target schema, and INSERTs into the target
--   table. This is where:
--     - Debezium metadata columns (__op, __source_ts_ms) are remapped to
--       ClickHouse-native columns (_version, _deleted)
--     - Unix millisecond timestamps are converted to DateTime64
--     - String-encoded decimals are cast to Decimal
--     - Soft-delete logic is applied (__op='d' → _deleted=1)
--
-- Tier 3 — ReplacingMergeTree (deduplicated target):
--   The final, queryable table. ReplacingMergeTree is a MergeTree variant
--   that deduplicates rows by keeping the one with the highest _version value.
--   This gives us UPSERT semantics: when a PostgreSQL UPDATE arrives as a new
--   CDC event with a higher __source_ts_ms, the MV inserts it as a new row
--   with _version = __source_ts_ms. At merge time, ClickHouse keeps only the
--   row with the highest _version per ORDER BY key — effectively "overwriting"
--   the old version. Deletes are simulated via the _deleted flag (no true
--   DELETE exists in MergeTree — it's columnar-append-only).
--
-- IMPORTANT CAVEAT — Deduplication is eventual, not immediate:
--   ReplacingMergeTree deduplication happens during background merges, NOT at
--   INSERT time. Between an INSERT of a new version and the next merge, queries
--   may see BOTH the old and new row. Production queries must use FINAL:
--     SELECT * FROM packages FINAL WHERE ...
--   This forces deduplication at query time (at a performance cost). For this
--   PoC dashboard, we accept eventual consistency and only use FINAL on KPI
--   cards where exact counts matter.
--
-- =============================================================================

CREATE DATABASE IF NOT EXISTS logistics;

-- ===== PACKAGES PIPELINE =====

-- =============================================================================
-- TIER 1: PACKAGES QUEUE (Kafka Engine — ephemeral consumer buffer)
-- =============================================================================
--
-- WHY Kafka Engine (not Kafka table function or external stream):
--   The Kafka Engine TABLE is the recommended pattern for persistent CDC
--   ingestion. Unlike the kafka() table function (which creates a one-shot
--   read), the Kafka Engine table maintains consumer group state, commits
--   offsets to Kafka, and survives ClickHouse restarts — it resumes from the
--   last committed offset automatically.
--
-- DEBEZIUM COLUMN MAPPING (ExtractNewRecordState SMT):
--   Debezium's ExtractNewRecordState Single Message Transform flattens the
--   complex Debezium envelope into simple key-value JSON. After the SMT,
--   each Kafka message looks like:
--     {
--       "package_id": 42,
--       "tracking_number": "JNT-12345",
--       ...business columns...
--       "__op": "u",              ← change operation type
--       "__table": "packages",    ← source table name
--       "__source_ts_ms": 1719000000000,  ← epoch millis of the change
--       "__deleted": "false"      ← soft-delete flag (SMT configuration)
--     }
--
-- Column-by-column explanation of the Debezium metadata columns:
--
--   __op (String):
--     The CDC operation type as a single character:
--       'c' = CREATE (INSERT in PostgreSQL)
--       'u' = UPDATE
--       'd' = DELETE
--       'r' = READ (initial snapshot row — Debezium treats snapshots as 'r')
--     The MV uses this to decide whether to set _deleted=1.
--
--   __table (String):
--     The source table name (e.g., "packages"). Useful for multi-table CDC
--     pipelines where a single Kafka topic carries events from multiple
--     source tables. Here it's redundant (one topic per table), but we
--     declare it for schema completeness and debugging.
--
--   __source_ts_ms (Int64):
--     Unix timestamp in milliseconds of when the change occurred at the SOURCE
--     (PostgreSQL side), NOT when Debezium processed it. This is critical:
--     it represents the actual event time, not the ingestion time. Since
--     PostgreSQL writes TIMESTAMPTZ as UTC internally, this is always UTC.
--     We use this as _version for ReplacingMergeTree deduplication because
--     it's monotonic — later changes have higher timestamps.
--
--   __deleted (String):
--     Set to "true" or "false" by Debezium's ExtractNewRecordState SMT when
--     handle.deletes.mode=rewrite. When PostgreSQL DELETEs a row, instead of
--     sending a Kafka tombstone (null value, which ClickHouse can't parse),
--     the SMT rewrites the message with __deleted="true" and includes the
--     before-image columns. This is the "soft-delete" pattern.
--
-- DATA TYPE NOTES:
--   All non-metadata columns mirror the PostgreSQL source types, but with
--   ClickHouse-native equivalents for ingestion efficiency:
--   - BIGSERIAL → UInt64 (unsigned 64-bit, no negative PKs)
--   - INT → UInt32
--   - VARCHAR/String → String (ClickHouse has no length-limited string)
--   - DECIMAL(12,2) → String at queue level (converted to Decimal in MV)
--                      because Debezium serializes decimals as strings to
--                      avoid floating-point precision loss in JSON.
--   - TIMESTAMPTZ → Int64 (epoch milliseconds from Debezium)
--
CREATE TABLE IF NOT EXISTS logistics.packages_queue (
    package_id       UInt64,
    tracking_number  String,
    sender_name      String,
    sender_city      String,
    receiver_name    String,
    receiver_city    String,
    courier_name     String,
    courier_id       UInt32,
    weight_g         UInt32,
    package_type     String,
    status           String,
    shipping_cost    String,
    created_at       Int64,
    updated_at       Int64,
    __op             String,
    __table          String,
    __source_ts_ms   Int64,
    __deleted        String
) ENGINE = Kafka
-- =============================================================================
-- KAFKA ENGINE SETTINGS (consumer configuration)
-- =============================================================================
--
-- kafka_broker_list = 'kafka:9092':
--   Docker Compose service name resolves via Docker DNS. Using a single broker
--   is fine for development; production needs multiple comma-separated brokers
--   for failover (e.g., 'kafka1:9092,kafka2:9092,kafka3:9092').
--
-- kafka_topic_list = 'cdc.public.packages':
--   Maps directly to the Debezium topic naming convention:
--     cdc.<schema>.<table>
--   where "cdc" is the connector's database.server.name prefix configured in
--   the Debezium connector JSON. Every Debezium-managed table gets one Kafka
--   topic following this pattern. Multiple topics can be consumed by listing
--   them comma-separated (e.g., 'cdc.public.packages,cdc.public.tracking_events')
--   but one-queue-per-table is cleaner for MV separation.
--
-- kafka_group_name = 'ch_logistics_packages':
--   The Kafka consumer group ID. ClickHouse stores committed offsets in Kafka
--   under this group name, enabling:
--     - At-least-once delivery: if ClickHouse crashes mid-block, it re-reads
--       the uncommitted offset range. Combined with ReplacingMergeTree
--       deduplication, this is safe — duplicates are merged away.
--     - Multi-instance load balancing: if you run multiple ClickHouse instances
--       with the same group_name, Kafka partitions are distributed across them.
--
-- kafka_format = 'JSONEachRow':
--   Tells ClickHouse that each Kafka message is a single JSON object with one
--   line per row (newline-delimited JSON). This is the format Debezium's
--   ExtractNewRecordState SMT produces. Alternatives:
--     - AvroConfluent: requires Schema Registry (more complex, better schema
--       evolution for production).
--     - Protobuf: compact but requires .proto files synced to ClickHouse.
--   JSONEachRow is the simplest for PoC — human-readable, no schema registry.
--
-- kafka_num_consumers = 2:
--   Each consumer is a separate OS thread that polls Kafka independently.
--   With 2 consumers on a topic with ≥2 partitions, ClickHouse achieves
--   parallel ingestion (each consumer handles a subset of partitions).
--   Rule of thumb: set kafka_num_consumers ≤ topic partition count.
--   More consumers = higher throughput, but more memory pressure (each
--   consumer buffers its own block before flushing to the MV).
--
-- kafka_thread_per_consumer = 1:
--   When true (default), each consumer gets a dedicated OS thread. This is
--   ideal for CPU-bound MV transforms (timestamp conversion, decimal casting).
--   When false, consumers share a thread pool — useful for I/O-bound workloads
--   where context switching overhead dominates. CDC transforms are CPU-light
--   so dedicated threads are fine.
--
SETTINGS
    kafka_broker_list = 'kafka:9092',
    kafka_topic_list = 'cdc.public.packages',
    kafka_group_name = 'ch_logistics_packages',
    kafka_format = 'JSONEachRow',
    kafka_num_consumers = 2,
    kafka_thread_per_consumer = 1;

-- =============================================================================
-- TIER 3: PACKAGES TARGET (ReplacingMergeTree — deduplicated sink)
-- =============================================================================
--
-- WHY ReplacingMergeTree (not plain MergeTree, CollapsingMergeTree, or
--     VersionedCollapsingMergeTree):
--
--   ReplacingMergeTree is the simplest deduplication engine that matches CDC
--   semantics: "keep the latest version of each row." When ClickHouse merges
--   data parts, it groups rows by the ORDER BY key (package_id) and keeps
--   only the row with the highest _version. This gives us UPSERT behavior
--   without application-level logic.
--
--   Comparison with alternatives:
--     - MergeTree (plain): no deduplication. CDC UPDATEs would create
--       duplicate rows — the dashboard would see stale data.
--     - CollapsingMergeTree: requires sign column (+1/-1) for pair-based
--       cancellation. In CDC, we'd need an explicit "cancel" event for each
--       UPDATE, which Debezium does NOT produce. Impractical.
--     - VersionedCollapsingMergeTree: like Collapsing, but deduplicates by
--       version. Still needs sign pairs — same problem.
--     - ReplacingMergeTree: no pairing needed. Just insert new versions and
--       let merges do the work. Perfect for CDC UPSERT semantics.
--
--   Trade-off: deduplication is NOT immediate (see IMPORTANT CAVEAT above).
--   Use FINAL modifier for exact-state queries.
--
-- WHY _version = __source_ts_ms (not rowversion or sequence number):
--   PostgreSQL does not expose a global row version. Using __source_ts_ms
--   (the timestamp of the WAL record) gives us a monotonic version because:
--     1. WAL records are ordered by commit time within a transaction stream.
--     2. Later changes have strictly greater timestamps (same transaction
--        can have multiple changes, but pgoutput emits them in order).
--   Caution: if two transactions commit at the exact same millisecond, the
--   tie is broken arbitrarily by ReplacingMergeTree. For this PoC, this is
--   acceptable. For production with high-concurrency writes, consider adding
--   a sequence column or using Debezium's LSN as the version.
--
-- WHY _deleted (UInt8 DEFAULT 0):
--   ClickHouse MergeTree engines are columnar-append-only — there is no
--   row-level DELETE. Instead, we use a soft-delete flag:
--     _deleted = 0 → row is "alive"
--     _deleted = 1 → row is "deleted" (PostgreSQL deleted this row)
--   Queries must filter: WHERE _deleted = 0 (or use FINAL, which respects
--   the deduplication and keeps the latest _version row even if it's deleted).
--
--   DEFAULT 0: new rows without an explicit _deleted value are alive.
--   The MV sets _deleted=1 when __op='d' or __deleted='true'.
--
-- WHY LOW_CARDINALITY on status, courier_name, package_type, sender_city,
--     receiver_city:
--   ClickHouse's LowCardinality type uses dictionary encoding:
--     - A separate dictionary file stores unique values (e.g., ["created",
--       "in_transit", "delivered", ...])
--     - Column data stores only dictionary indexes (UInt8 or UInt16)
--   Benefits in a CDC context:
--     1. Compression: a String column storing "in_transit" uses 11+ bytes
--        per row. LowCardinality stores 1–2 bytes per row. With millions of
--        tracking events, this saves gigabytes.
--     2. Query speed: filter operations (`WHERE status = 'delivered'`) use
--        integer comparison on the dictionary index, not string comparison.
--     3. JOIN speed: dictionary indexes are hashable and fit in CPU cache.
--   Rule of thumb: use LowCardinality on columns with <10K distinct values.
--   Status (~6 values), courier_name (~5), package_type (~5), city (~50)
--   all qualify.
--
-- WHY NOT LowCardinality on tracking_number:
--   Tracking numbers are unique per row — cardinality = row count. Dictionary
--   encoding would produce a dictionary as large as the data, defeating the
--   purpose and actually hurting performance (double the I/O for dict lookups).
--
-- WHY DateTime64(3, 'Asia/Jakarta'):
--   DateTime64 stores timestamps with sub-second precision (3 = milliseconds).
--   In CDC, __source_ts_ms has millisecond precision — we'd lose information
--   if we stored it as DateTime (second resolution).
--   'Asia/Jakarta' timezone: the dashboard queries display times in local TZ.
--   Storing with an explicit timezone avoids timezone conversion in every query.
--   Debezium emits __source_ts_ms in UTC — the MV's fromUnixTimestamp64Milli()
--   auto-converts to the column's declared timezone.
--
-- WHY ORDER BY (package_id):
--   This is the primary sort key and the deduplication scope for
--   ReplacingMergeTree: rows with the same (package_id) are deduplicated
--   against each other (keeping highest _version). Other columns in ORDER BY
--   expand the deduplication scope — adding more columns means "rows with
--   these values in common are treated as duplicates."
--   Since package_id is the PostgreSQL PK and unique, it's the natural choice.
--
-- WHY PARTITION BY toYYYYMM(updated_at):
--   Monthly partitions based on the last-update timestamp. Benefits:
--     1. Data lifecycle: TTL can DROP whole partitions older than N months.
--        Cheaper than row-by-row TTL which rewrites parts.
--     2. Query pruning: queries with `WHERE updated_at >= ...` skip irrelevant
--        partitions entirely (the partition key is in the file path).
--     3. Merge efficiency: merges operate within a partition — they don't
--        cross partition boundaries. Smaller partitions = faster merges.
--   Note: using updated_at (not created_at) means a row may move to a new
--   partition when updated. This is fine for CDC because the old version is
--   kept until the next merge deduplicates it.
--
-- WHY index_granularity = 8192:
--   ClickHouse divides each data part into "granules" of N rows (default 8192).
--   Each granule has one index entry (min/max of the ORDER BY columns).
--   index_granularity = 8192 means the sparse index skips ~8192 rows per lookup.
--   For CDC workloads with <1M rows and point queries on package_id, the default
--   is fine. Lower granularity (e.g., 256) gives faster point lookups at the cost
--   of a larger index file — useful if the dashboard does many package_id lookups.
--
CREATE TABLE IF NOT EXISTS logistics.packages (
    package_id       UInt64,
    tracking_number  String,
    sender_name      String,
    sender_city      LowCardinality(String),
    receiver_name    String,
    receiver_city    LowCardinality(String),
    courier_name     LowCardinality(String),
    courier_id       UInt32,
    weight_g         UInt32,
    package_type     LowCardinality(String),
    status           LowCardinality(String),
    shipping_cost    Decimal(12,2),
    created_at       DateTime64(3, 'Asia/Jakarta'),
    updated_at       DateTime64(3, 'Asia/Jakarta'),
    _version         UInt64,
    _deleted         UInt8 DEFAULT 0
) ENGINE = ReplacingMergeTree(_version)
ORDER BY (package_id)
PARTITION BY toYYYYMM(updated_at)
SETTINGS index_granularity = 8192;

-- =============================================================================
-- TIER 2: PACKAGES MATERIALIZED VIEW (transform bridge)
-- =============================================================================
--
-- WHY Materialized View (not a scheduled INSERT...SELECT job):
--   The MV is an event-driven INSERT trigger — it fires automatically whenever
--   the Kafka Engine flushes a block of consumed rows. This gives us:
--     - Sub-second ingestion latency: rows appear in the target table within
--       1–2 seconds of the PostgreSQL write.
--     - Backpressure handling: if the MV SELECT is slow (e.g., complex
--       transforms), the Kafka Engine buffers messages until the MV catches up.
--       No messages are lost — offsets are committed only after the MV succeeds.
--     - Exactly-once-like semantics: combined with ReplacingMergeTree, duplicate
--       inserts (from consumer rebalance) are harmlessly deduplicated.
--
-- TRANSFORMATION LOGIC:
--
--   toDecimal64(shipping_cost, 2):
--     Debezium serializes PostgreSQL DECIMAL(12,2) as a String in JSON ("15000.50")
--     because JSON has no native decimal type and floating-point would lose
--     precision. toDecimal64() parses the string into ClickHouse's Decimal(12,2)
--     with exact fixed-point arithmetic. Why not Decimal128? 12 digits fits
--     comfortably in Decimal64 (18 significant digits max).
--
--   fromUnixTimestamp64Milli(created_at):
--     Debezium emits TIMESTAMPTZ columns as Unix epoch milliseconds (Int64).
--     fromUnixTimestamp64Milli() converts to DateTime64(3), preserving
--     millisecond precision. The target column's timezone ('Asia/Jakarta') is
--     applied during the conversion.
--
--   __source_ts_ms AS _version:
--     Remaps the Debezium metadata to ClickHouse's deduplication column. The
--     column name changes from Debezium's convention (__ prefix = metadata) to
--     ClickHouse's convention (_ prefix = system column). __source_ts_ms is
--     always the epoch millisecond of the change at the source.
--
--   if(__op = 'd' OR __deleted = 'true', 1, 0) AS _deleted:
--     Soft-delete detection. Two conditions:
--       __op = 'd': Debezium detected a DELETE in PostgreSQL's WAL. The
--         ExtractNewRecordState SMT rewrites this with the before-image columns
--         so we can store a tombstone row.
--       __deleted = 'true': Redundant safety check. If the SMT is configured
--         with handle.deletes.mode=rewrite, __deleted is also set. Having both
--         checks makes the pipeline robust to SMT configuration changes.
--     If neither condition is true, _deleted = 0 (row is alive).
--
-- WHERE __op IN ('c', 'u', 'r', 'd'):
--   Filters the incoming Debezium events to accepted operation types:
--     'c' = CREATE — new row, standard INSERT
--     'u' = UPDATE — existing row changed, becomes a new _version
--     'r' = READ — initial snapshot row (treated like a CREATE)
--     'd' = DELETE — row removed, becomes _deleted=1 tombstone
--   Excluded operations: tombstone messages (null value), heartbeat messages,
--   and transaction metadata events. This filter is the single point of
--   defense against malformed or unexpected Kafka messages.
--
CREATE MATERIALIZED VIEW IF NOT EXISTS logistics.packages_mv TO logistics.packages AS
SELECT
    package_id,
    tracking_number,
    sender_name,
    sender_city,
    receiver_name,
    receiver_city,
    courier_name,
    courier_id,
    weight_g,
    package_type,
    status,
    toDecimal64(shipping_cost, 2)     AS shipping_cost,
    fromUnixTimestamp64Milli(created_at) AS created_at,
    fromUnixTimestamp64Milli(updated_at) AS updated_at,
    __source_ts_ms                     AS _version,
    if(__op = 'd' OR __deleted = 'true', 1, 0) AS _deleted
FROM logistics.packages_queue
WHERE __op IN ('c', 'u', 'r', 'd');

-- ===== TRACKING EVENTS PIPELINE =====

-- =============================================================================
-- TRACKING EVENTS QUEUE (Kafka Engine)
-- =============================================================================
--
-- WHY no __deleted or __table column (unlike packages_queue):
--   Tracking events are IMMUTABLE in PostgreSQL (INSERT-only, no UPDATE/DELETE).
--   This means:
--     - No __deleted column needed: there will never be a CDC delete event
--       (__op='d') for this table. Debezium never sends __deleted="true".
--     - No __table column needed: we know all events come from tracking_events.
--       The __table column is only useful for multi-table topic routing.
--   The simplified schema reflects the simpler CDC semantics — fewer columns to
--   maintain, less WAL overhead, faster ingestion.
--
-- WHY tracking_events_queue topic maps to cdc.public.tracking_events:
--   Each Debezium-managed table gets its own Kafka topic:
--     cdc.<schema>.<table>
--   Separate topics = separate Kafka Engine consumers = independent consumer
--   group offsets. If the packages ingestion stalls (e.g., large backfill),
--   tracking events continue flowing independently.
--
CREATE TABLE IF NOT EXISTS logistics.tracking_events_queue (
    event_id         UInt64,
    package_id       UInt64,
    tracking_number  String,
    status           String,
    location         String,
    notes            String,
    created_at       Int64,
    __op             String,
    __source_ts_ms   Int64
) ENGINE = Kafka
SETTINGS
    kafka_broker_list = 'kafka:9092',
    kafka_topic_list = 'cdc.public.tracking_events',
    kafka_group_name = 'ch_logistics_tracking',
    kafka_format = 'JSONEachRow',
    kafka_num_consumers = 2,
    kafka_thread_per_consumer = 1;

-- =============================================================================
-- TRACKING EVENTS TARGET (ReplacingMergeTree — no _deleted needed)
-- =============================================================================
--
-- WHY no _deleted column (unlike packages):
--   Tracking events are immutable — there is no CDC DELETE to handle.
--   The source table only receives INSERTs, so the Debezium stream only
--   produces 'c' (CREATE) and 'r' (snapshot READ) events. A _deleted flag
--   would always be 0, wasting a column and UInt8 per row in every data part.
--   Removing it saves storage and simplifies query logic.
--
-- WHY no index_granularity override (uses default 8192):
--   Tracking_events is an append-only time-series table. Queries are typically
--   range scans on created_at (e.g., "events in the last 24 hours"), not point
--   lookups. The default 8192 granularity is optimal for range scans — the
--   sparse index skips large chunks efficiently during partition pruning.
--
-- WHY ORDER BY (event_id, package_id) — composite sort key:
--   event_id alone is unique (BIGSERIAL PK from PostgreSQL), but adding
--   package_id as a secondary sort key improves query performance for the
--   most common query pattern: "all events for package X, ordered by time."
--   Since package_id is first in the ORDER BY, rows for the same package
--   are stored adjacently in each data part — columnar compression benefits
--   from correlated data locality.
--
-- WHY PARTITION BY toYYYYMM(created_at):
--   created_at is the actual event time (not an update time). Since this table
--   is append-only, rows never move between partitions — unlike packages where
--   updated_at-based partitioning causes partition migration. This is ideal for
--   time-series analytics: "daily event volume" queries hit a single partition.
--
--   Comparison with packages PARTITION BY toYYYYMM(updated_at):
--     - packages: mutable rows → partition by updated_at to track latest state
--     - tracking_events: immutable rows → partition by created_at because rows
--       never change partition membership
--
CREATE TABLE IF NOT EXISTS logistics.tracking_events (
    event_id         UInt64,
    package_id       UInt64,
    tracking_number  String,
    status           LowCardinality(String),
    location         String,
    notes            String,
    created_at       DateTime64(3, 'Asia/Jakarta'),
    _version         UInt64
) ENGINE = ReplacingMergeTree(_version)
ORDER BY (event_id, package_id)
PARTITION BY toYYYYMM(created_at);

-- =============================================================================
-- TRACKING EVENTS MATERIALIZED VIEW (no soft-delete logic needed)
-- =============================================================================
--
-- WHY WHERE __op IN ('c', 'r') (no 'd', no 'u'):
--   Immutable tables only produce CREATE ('c') and snapshot READ ('r') events.
--   No UPDATE ('u') because rows never change. No DELETE ('d') because rows
--   are never removed. This is a simpler, faster filter than packages_mv
--   because there's no soft-delete logic:
--     - No if(__op='d', 1, 0) expression
--     - No _deleted column check
--     - The WHERE clause is purely a safety/normalization filter
--
-- WHY no toDecimal64() conversion (unlike packages):
--   tracking_events has no DECIMAL columns. All source columns are
--   integers (BIGINT/BIGSERIAL) or strings (VARCHAR/TEXT). Timestamps
--   still need fromUnixTimestamp64Milli() conversion.
--
-- WHY no __op column in target (unlike the queue table):
--   The __op is a transient Debezium metadata column — it's used by the MV
--   for routing logic (WHERE filter) but is NOT persisted. Once the row reaches
--   the target ReplacingMergeTree, the __op has served its purpose. Persisting
--   it wastes storage and adds no analytical value to the dashboard.
--
-- WHY _version = __source_ts_ms (same as packages):
--   ReplacingMergeTree needs a version column for deduplication. Even though
--   tracking_events is immutable, CDC can produce duplicates:
--     - Consumer rebalance: Kafka re-assigns partitions; the new consumer may
--       re-read the last committed offset range (at-least-once).
--     - Snapshot overlap: Debezium may emit a row during the initial snapshot
--       AND as a CDC event if the row was inserted during snapshot window.
--   _version ensures the MV inserts the same row multiple times, only the
--   latest is kept at merge time.
--
CREATE MATERIALIZED VIEW IF NOT EXISTS logistics.tracking_events_mv TO logistics.tracking_events AS
SELECT
    event_id,
    package_id,
    tracking_number,
    status,
    location,
    notes,
    fromUnixTimestamp64Milli(created_at) AS created_at,
    __source_ts_ms                       AS _version
FROM logistics.tracking_events_queue
WHERE __op IN ('c', 'r');
