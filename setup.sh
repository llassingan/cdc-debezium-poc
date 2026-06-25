#!/bin/bash
# =============================================================================
# CDC Pipeline Bootstrap Script
# =============================================================================
# This script bootstraps the entire CDC pipeline in one command:
#   chmod +x setup.sh && ./setup.sh
#
# The pipeline stages and what this script does for each:
#   Stage 1: Infrastructure  → docker compose up -d (all 6 services)
#   Stage 2: CDC Connector   → POST to Kafka Connect REST API (Debezium config)
#   Stage 3: OLAP Ingestion  → CREATE TABLE IF NOT EXISTS on ClickHouse
#   Stage 4: Verification    → Check connector status + ClickHouse tables
#
# Why a script instead of declarative config? The Debezium connector config
# MUST be sent as an HTTP POST AFTER Kafka Connect is ready. There's no
# docker-compose mechanism for "wait for REST API, then POST JSON" —
# that's an imperative operation. The ClickHouse init SQL runs automatically
# on first boot, but this script handles the re-run case gracefully.
# =============================================================================
set -e                                        # Fail fast on any error — no partial state

# ---------------------------------------------------------------------------
# STEP 0: Environment file — idempotent bootstrap
# ---------------------------------------------------------------------------
# Copies .env.example to .env only if .env doesn't already exist. This means
# first-time users get sensible defaults, and experienced users can customize
# .env before running setup.sh without their changes being overwritten.
[ -f .env ] || cp .env.example .env

# ---------------------------------------------------------------------------
# STEP 1: Start all 6 services
# ---------------------------------------------------------------------------
# docker compose up -d starts all services defined in docker-compose.yml
# in dependency order (respecting depends_on and healthcheck conditions).
# Services start in parallel where possible: PostgreSQL, Kafka, and
# ClickHouse boot independently, while Kafka Connect waits for PG+Kafka,
# generator waits for PG, and dashboard waits for ClickHouse.
#
# The -d flag daemonizes: all services run in the background. We need
# foreground control to proceed with connector registration.
docker compose up -d

# ---------------------------------------------------------------------------
# STEP 2: Wait for Kafka Connect REST API
# ---------------------------------------------------------------------------
# Kafka Connect exposes a REST API on port 8083. We can't register the
# Debezium connector until this API is available. The startup sequence is:
#   Kafka starts → Kafka Connect starts → Connect loads Debezium plugin →
#   REST API becomes available
#
# We poll every 2 seconds. Connect typically takes 15-30s to be ready
# (it must download/initialize the Debezium plugin JARs on first run).
# There's no built-in healthcheck in docker-compose.yml for kafka-connect
# because Docker healthchecks can't check HTTP endpoints that don't exist
# until a lengthy startup completes. The polling loop here is simpler.
echo "Waiting for Kafka Connect..."
until curl -s http://localhost:9003/ > /dev/null 2>&1; do sleep 2; done

# ---------------------------------------------------------------------------
# STEP 3: Register the Debezium PostgreSQL CDC Connector
# ---------------------------------------------------------------------------
# This POST creates a connector inside Kafka Connect. Once registered,
# Connect manages the connector's full lifecycle — starting it, monitoring
# it, and resuming from the last committed offset after restarts.
#
# The connector configuration below is the heart of the CDC pipeline.
# Let's break down each key setting:
echo "Registering Debezium connector..."

# The connector configuration JSON is the heart of the CDC pipeline.
# Each setting is explained below. Key concepts demonstrated:
#
# CONNECTOR IDENTITY: connector.class tells Kafka Connect which Java plugin to load.
#   Debezium ships multiple connectors; PostgresConnector is PostgreSQL-specific.
#
# SOURCE CONNECTION: Docker DNS names used because the connector runs inside the
#   kafka-connect container. "postgres" resolves to the PG container, port 5432
#   is the internal (not host-mapped) port. The "debezium" user has REPLICATION
#   privilege but cannot INSERT/UPDATE/DELETE (principle of least privilege).
#
# TOPIC NAMING: prefix="cdc" produces topics like cdc.public.packages and
#   cdc.public.tracking_events. The namespace convention helps when multiple
#   connectors share a Kafka cluster.
#
# TABLE FILTERING: Only our two application tables are captured. Without this,
#   Debezium would try to capture every table in public schema including system
#   tables — producing noise and unnecessary Kafka topics.
#
# LOGICAL DECODING: pgoutput is PostgreSQL's built-in plugin since PG 10.
#   WHY pgoutput over alternatives:
#     - wal2json: JSON output, but requires an extension
#     - decoderbufs: Protobuf output, requires an extension
#     - test_decoding: built-in but lossy (text format, no type info)
#   pgoutput is maintained by PG core team — the most reliable choice.
#
# REPLICATION SLOT: A named cursor in the WAL. If the connector stops, the slot
#   preserves WAL segments so Debezium resumes exactly where it left off.
#   Explicit naming makes it easy to identify in pg_stat_replication.
#
# PUBLICATION: pgoutput requires a named set of published tables. Created in
#   01_schema.sql. Debezium could auto-create it, but explicit control is safer.
#
# DECIMAL HANDLING: "string" mode passes DECIMAL values as strings to avoid
#   JavaScript precision loss in JSON. ClickHouse converts back to Decimal(12,2)
#   in the Materialized View.
#
# TOMBSTONES: Disabled. In standard Kafka, deletes emit tombstones (key + null
#   value) to enable log compaction. ClickHouse's ReplacingMergeTree handles
#   deletes via the __deleted flag from the SMT transform — simpler format.
#
# OPERATION FILTERING: "t" skips TRUNCATE. Other ops (c/u/d/r) are all captured.
#   We never truncate in this PoC, and TRUNCATE would cause an expensive full
#   table re-snapshot.
#
# SNAPSHOT MODE: "initial" takes a consistent snapshot on first run before
#   streaming live changes — ensures zero data loss. Alternatives: "never"
#   (misses existing data), "always" (wasteful re-snapshot), "initial_only"
#   (one-time migration).
#
# ===== SINGLE MESSAGE TRANSFORM (SMT) =====
# Debezium wraps every CDC event in a complex envelope:
#   { "before": {...}, "after": {...}, "op": "u", "source": {...} }
# ExtractNewRecordState ("unwrap") flattens this to just the row data plus
# metadata fields. Applied INSIDE Kafka Connect BEFORE the message reaches
# Kafka, so ClickHouse's Kafka Engine receives clean, flat JSON records.
#
# add.fields: The unwrap SMT discards envelope metadata; we add back three
#   critical fields ClickHouse needs:
#     - op: Operation type (c/u/d/r) — used in MV WHERE clause
#     - table: Source table — useful for multi-table routing
#     - source.ts_ms: Event timestamp in epoch ms — used as _version for
#       ReplacingMergeTree deduplication (higher = newer)
#
# delete.handling.mode: "rewrite" emits the deleted row with __deleted:"true"
#   instead of null. ClickHouse's MV sets _deleted=1, queries use FINAL to filter.

curl -s -X POST http://localhost:9003/connectors \
  -H "Content-Type: application/json" \
  -d '{
    "name": "postgres-cdc",
    "config": {
      "connector.class": "io.debezium.connector.postgresql.PostgresConnector",
      "database.hostname": "postgres",
      "database.port": "5432",
      "database.user": "debezium",
      "database.password": "debezium",
      "database.dbname": "logistics",
      "topic.prefix": "cdc",
      "table.include.list": "public.packages,public.tracking_events",
      "plugin.name": "pgoutput",
      "slot.name": "debezium_slot",
      "publication.name": "dbz_publication",
      "decimal.handling.mode": "string",
      "tombstones.on.delete": "false",
      "skipped.operations": "t",
      "snapshot.mode": "initial",
      "transforms": "unwrap",
      "transforms.unwrap.type": "io.debezium.transforms.ExtractNewRecordState",
      "transforms.unwrap.add.fields": "op,table,source.ts_ms",
      "transforms.unwrap.delete.handling.mode": "rewrite"
    }
  }' | jq .

# ---------------------------------------------------------------------------
# STEP 4: Give ClickHouse time to create kafka Engine tables
# ---------------------------------------------------------------------------
# After the connector starts producing messages, the Kafka topics exist
# with data. ClickHouse"s init SQL (clickhouse/init/01_tables.sql) runs
# automatically on first container start and creates the Kafka Engine tables.
# These tables connect to the Kafka topics and begin consuming immediately.
#
# However, there"s a race: the connector might not have produced messages
# by the time ClickHouse finishes init. This 10-second buffer gives the
# connector time to create the topics and produce initial messages before
# we verify the ClickHouse pipeline.
echo "Connector registered. Waiting for ClickHouse tables..."
sleep 10

# ---------------------------------------------------------------------------
# STEP 5: Deploy ClickHouse pipeline tables (idempotent)
# ---------------------------------------------------------------------------
# On FIRST run, ClickHouse auto-executes /docker-entrypoint-initdb.d/*.sql
# during container startup. This creates the Kafka Engine tables, target
# MergeTree tables, and Materialized Views.
#
# On SUBSEQUENT runs (e.g., after docker compose down/up with persisted
# volumes), the init scripts DON"T re-run. This step ensures the tables
# exist regardless — using CREATE TABLE IF NOT EXISTS (idempotent SQL).
#
# The --multiquery flag lets us send the entire SQL file as a single
# execution batch. The -T flag disables pseudo-TTY allocation (important
# when redirecting heredoc/stdin through docker exec).
echo "Deploying ClickHouse pipeline tables..."
docker compose exec -T clickhouse clickhouse-client \
  -u ${CLICKHOUSE_USER:-admin} --password ${CLICKHOUSE_PASSWORD:-admin123} \
  --multiquery < clickhouse/init/01_tables.sql

# ---------------------------------------------------------------------------
# STEP 6: Verify ClickHouse tables exist
# ---------------------------------------------------------------------------
# Quick sanity check — queries system.tables to confirm our logistics
# database has the expected tables. A fresh setup should show:
#   packages_queue, packages_mv, packages,
#   tracking_events_queue, tracking_events_mv, tracking_events
echo "Verifying ClickHouse..."
docker compose exec -T clickhouse clickhouse-client \
  -u admin --password admin123 \
  -q "SELECT name FROM system.tables WHERE database='logistics'"

# ---------------------------------------------------------------------------
# STEP 7: Verify Debezium connector health
# ---------------------------------------------------------------------------
# Queries the Connect REST API for connector status. The response includes
# connector.state (RUNNING/FAILED/PAUSED) and task-level states.
# "RUNNING" means: the connector has connected to PG, created its
# replication slot, and is actively streaming WAL changes to Kafka.
echo "Connector status:"
curl -s http://localhost:9003/connectors/postgres-cdc/status | jq .

# ---------------------------------------------------------------------------
# STEP 8: Print summary
# ---------------------------------------------------------------------------
echo ""
echo "All services running!"
echo "  Dashboard:    http://localhost:9000"
echo "  ClickHouse:   http://localhost:9004"
echo "  Kafka:        localhost:9002"
echo "  PostgreSQL:   localhost:9001"
echo "  Generator writing every ${CREATE_DATA_INTERVAL:-5}s"
