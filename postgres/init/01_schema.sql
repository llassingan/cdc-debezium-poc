-- =============================================================================
-- CDC REPLICATION USER (Debezium Connect → PostgreSQL via pgoutput plugin)
-- =============================================================================
--
-- WHY a dedicated replication user:
--   Debezium needs a PostgreSQL user with REPLICATION privilege to create and
--   manage logical replication slots. The replication slot holds the WAL (Write-
--   Ahead Log) position so Debezium can resume from where it left off after a
--   restart — without this, CDC would lose events on disconnect.
--
-- WHY REPLICATION LOGIN:
--   The REPLICATION attribute grants the user permission to call the pg_create_
--   logical_replication_slot() and pg_logical_slot_get_changes() functions.
--   These are the low-level APIs Debezium uses to stream WAL changes via the
--   pgoutput plugin. Without it, Debezium cannot establish a CDC connection.
--
-- WHY pgoutput (vs wal2json / decoderbufs):
--   pgoutput is PostgreSQL's built-in logical decoding plugin (shipped since PG
--   9.5, enabled by default). Unlike third-party alternatives it requires zero
--   extra extensions and supports the pgoutput binary protocol which is faster
--   than JSON-based plugins. Debezium ships a native pgoutput adapter that
--   translates the binary stream into JSON change events on the Kafka side.
--
-- WHY ALTER DEFAULT PRIVILEGES:
--   New tables created after initial setup (e.g., via migrations) must
--   automatically be readable by Debezium. Without ALTER DEFAULT PRIVILEGES,
--   each new table would require a manual GRANT — a silent CDC gap waiting to
--   happen. This is a defensive measure for production pipelines.
--
-- WHY GRANT CREATE ON DATABASE:
--   Debezium uses pg_create_publication() to create a PUBLICATION object inside
--   the database. That operation needs CREATE privilege on the database level.
--   Without it, the connector registration fails with "permission denied".
--
-- WHY wal_level=logical (set in postgresql.conf, NOT this file):
--   Logical decoding writes row-level changes to WAL with enough metadata to
--   reconstruct INSERT/UPDATE/DELETE events. The default wal_level=replica only
--   writes enough for physical replication — logical decoding is disabled.
--   This is the single most critical PostgreSQL setting for any CDC pipeline.
--
CREATE ROLE debezium WITH REPLICATION LOGIN PASSWORD 'debezium';
GRANT CONNECT ON DATABASE logistics TO debezium;
GRANT USAGE ON SCHEMA public TO debezium;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO debezium;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO debezium;
GRANT CREATE ON DATABASE logistics TO debezium;

-- =============================================================================
-- PACKAGES TABLE (OLTP source — mutated by application, streamed via CDC)
-- =============================================================================
--
-- WHY BIGSERIAL (not UUID):
--   BIGSERIAL is a 64-bit auto-incrementing integer. In CDC, sequential PKs are
--   strongly preferred over UUIDs for three reasons:
--     1. WAL size: UUID is 16 bytes vs BIGINT's 8 bytes — doubles the WAL
--        overhead for every change event that includes the PK.
--     2. Index page splits: UUIDs are random, causing B-tree index fragmentation
--        on the PostgreSQL side (INSERTs scatter across pages). Sequential keys
--        write to the hot tail page — much better WAL throughput under CDC load.
--     3. Kafka partitioning: Debezium sends change events keyed by the PK.
--        Sequential keys give roughly uniform distribution across partitions,
--        whereas UUIDs can cause hot spots if the UUID generator has any bias.
--   Trade-off: BIGSERIAL leaks row counts. For this PoC that's acceptable; in
--   production with sensitive data, consider UUID or HASH-distributed keys.
--
-- WHY tracking_number UNIQUE NOT NULL:
--   The tracking number is the business-facing identifier (e.g., courier barcode).
--   It must be globally unique across all couriers. The UNIQUE constraint creates
--   a B-tree index that also speeds up point-lookups by tracking number. In CDC,
--   this index is also replicated — its WAL traffic is minimal (only changes to
--   the indexed columns generate index WAL entries in logical decoding).
--
-- WHY VARCHAR lengths (20–100):
--   PostgreSQL VARCHAR(n) doesn't save storage over TEXT (both use varlena with
--   the same TOAST mechanics), but the length constraint serves as a data quality
--   gate — it prevents upstream bugs from writing garbage into the CDC stream.
--   Debezium preserves these constraints as schema metadata in the Kafka Connect
--   schema registry, which downstream consumers can validate against.
--
-- WHY TIMESTAMPTZ (not TIMESTAMP):
--   TIMESTAMPTZ stores the instant in UTC internally and converts to the session
--   timezone on display. In a CDC pipeline spanning multiple timezone boundaries
--   (PostgreSQL → Kafka (UTC) → ClickHouse (Asia/Jakarta)), UTC-as-canonical
--   avoids timezone ambiguity. Debezium serializes TIMESTAMPTZ as epoch
--   milliseconds (Long) in the Kafka message, which is timezone-agnostic.
--
-- WHY updated_at column:
--   This is a denormalized cache of the last mutation time. In CDC, it serves
--   two purposes:
--     1. Change detection: downstream consumers can compare created_at vs
--        updated_at to distinguish inserts from updates without parsing the
--        Debezium __op field.
--     2. Incremental snapshots: Debezium can use this column as a watermark for
--        resuming partial snapshots after a connector restart.
--
CREATE TABLE IF NOT EXISTS packages (
    package_id      BIGSERIAL PRIMARY KEY,
    tracking_number VARCHAR(20) UNIQUE NOT NULL,
    sender_name     VARCHAR(100) NOT NULL,
    sender_city     VARCHAR(50) NOT NULL,
    receiver_name   VARCHAR(100) NOT NULL,
    receiver_city   VARCHAR(50) NOT NULL,
    courier_name    VARCHAR(50) NOT NULL,
    courier_id      INT NOT NULL,
    weight_g        INT NOT NULL,
    package_type    VARCHAR(20) NOT NULL,
    status          VARCHAR(30) NOT NULL DEFAULT 'created',
    shipping_cost   DECIMAL(12,2) NOT NULL,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    updated_at      TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================================================
-- PACKAGES INDEX STRATEGY (CDC-aware indexing)
-- =============================================================================
--
-- WHY idx_packages_status (non-unique B-tree on status):
--   The dashboard runs queries like "SELECT count() WHERE status='in_transit'".
--   A B-tree on a low-cardinality column like status enables fast index scans
--   for equality predicates. In CDC, this index is also replicated by Debezium
--   — but only index *changes* generate WAL. Since status changes are relatively
--   infrequent (a package changes status maybe 3–5 times in its lifecycle), the
--   WAL overhead of this index is negligible.
--
-- WHY idx_packages_courier (non-unique B-tree on courier_id):
--   Courier-performance queries (e.g., average delivery time per courier) need
--   fast courier_id lookups. Since courier_id is an INT (not a VARCHAR), the
--   index is compact and cheap to maintain — ideal for a high-write CDC source.
--   This also supports FK-style joins even though courier_id doesn't have a
--   formal FK constraint (couriers are seeded from application code).
--
-- WHY idx_packages_updated (non-unique B-tree on updated_at):
--   Two CDC-specific reasons:
--     1. Debezium incremental snapshots use this as a watermark column — the
--        connector issues "SELECT ... WHERE updated_at > $last_snapshot_ts"
--        to catch up on changes that happened during the snapshot window.
--        Without this index, those catchup queries would full-scan.
--     2. Dashboard time-range queries (e.g., "packages updated in the last
--        24 hours") benefit from range scans on this index.
--
CREATE INDEX idx_packages_status ON packages(status);
CREATE INDEX idx_packages_courier ON packages(courier_id);
CREATE INDEX idx_packages_updated ON packages(updated_at);

-- =============================================================================
-- TRACKING EVENTS TABLE (immutable append-only event log)
-- =============================================================================
--
-- WHY this table is immutable (INSERT-only, no UPDATE/DELETE):
--   Tracking events are a classic event-sourcing pattern: each status change
--   produces a new row — the old row is never modified. This has profound
--   implications for CDC:
--     1. WAL simplicity: only INSERT WAL records are generated. No BEFORE-image
--        or TOAST-change records. This yields the smallest possible WAL footprint
--        and the fastest possible logical decoding throughput.
--     2. No tombstone events: in CDC, a DELETE in the source produces a Kafka
--        tombstone (null-value message) that downstream consumers must handle
--        specially (e.g., via the __op field). Immutable tables eliminate this
--        complexity entirely — every Kafka message has a payload.
--     3. Time-travel queries: since rows are never deleted, ClickHouse can answer
--        "what was the package status on June 15th?" by simple range scan. No
--        need for temporal tables or history snapshots.
--
-- WHY no updated_at column:
--   Immutable rows don't change — created_at fully describes when the event
--   occurred. Adding an updated_at would be misleading (it would always equal
--   created_at) and would waste 8 bytes per row.
--
-- WHY FK to packages (REFERENCES packages(package_id)):
--   The foreign key guarantees referential integrity: you can't insert a tracking
--   event for a package that doesn't exist. In CDC, Debezium respects FK
--   constraints during the initial snapshot — it snapshots parent tables before
--   child tables to maintain consistency at the Kafka topic level.
--   Trade-off: FKs add a small INSERT overhead (the constraint is checked on
--   each write), but in an append-only table this is acceptable.
--
-- WHY BIGINT for package_id (not BIGSERIAL):
--   package_id is a foreign key referencing packages.package_id (BIGSERIAL).
--   BIGINT matches the referenced column's type exactly. The FK column does not
--   auto-increment — the application provides the value.
--
-- WHY TEXT for notes (nullable):
--   Notes are optional free-form text. TEXT (unlike VARCHAR) has no length limit
--   and uses TOAST (The Oversized-Attribute Storage Technique) for values > 2KB,
--   compressing and out-of-lining them to a separate table. In CDC, TOAST columns
--   generate additional WAL records — but since notes are relatively small, they
--   fit inline most of the time, avoiding TOAST overhead.
--
-- WHY tracking_number is duplicated here (denormalized):
--   The tracking number is also in the packages table. This denormalization
--   allows queries against tracking_events to show the tracking number without
--   a JOIN to packages — critical for the dashboard, where every tracking event
--   row needs its human-readable identifier. In an OLAP context, controlled
--   denormalization is standard practice.
--
CREATE TABLE IF NOT EXISTS tracking_events (
    event_id        BIGSERIAL PRIMARY KEY,
    package_id      BIGINT NOT NULL REFERENCES packages(package_id),
    tracking_number VARCHAR(20) NOT NULL,
    status          VARCHAR(30) NOT NULL,
    location        VARCHAR(100) NOT NULL,
    notes           TEXT,
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================================================
-- TRACKING EVENTS INDEX STRATEGY
-- =============================================================================
--
-- WHY idx_tracking_package (non-unique B-tree on package_id):
--   The dominant query pattern is "show all tracking events for package X"
--   (the dashboard's package detail view). A B-tree on the FK column supports
--   fast index scans for this exact use case. Since package_id is a BIGINT
--   (8 bytes), the index entries are compact. In CDC, because tracking_events
--   is INSERT-only, every new row adds exactly one index entry — there are no
--   index updates (vacuum-friendly, WAL-minimal).
--
-- WHY idx_tracking_time (non-unique B-tree on created_at):
--   Time-series queries: "events in the last hour", "daily event volume".
--   The created_at column maps directly to when the event happened in reality,
--   making this a natural time-series index. Debezium's initial snapshot also
--   benefits — the connector can use this index for watermark-based incremental
--   snapshots when the table lacks an updated_at column.
--
CREATE INDEX idx_tracking_package ON tracking_events(package_id);
CREATE INDEX idx_tracking_time ON tracking_events(created_at);
