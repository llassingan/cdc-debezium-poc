#!/bin/bash
set -e

# 0. Copy .env if not exists
[ -f .env ] || cp .env.example .env

# 1. Start all services
docker compose up -d

# 2. Wait for Kafka Connect
echo "Waiting for Kafka Connect..."
until curl -s http://localhost:9003/ > /dev/null 2>&1; do sleep 2; done

# 3. Register Debezium connector
echo "Registering Debezium connector..."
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

echo "Connector registered. Waiting for ClickHouse tables..."
sleep 10

echo "Deploying ClickHouse pipeline tables..."
# The init SQL gets auto-run on first start.
# If ClickHouse was already running, run init manually:
docker compose exec -T clickhouse clickhouse-client \
  -u ${CLICKHOUSE_USER:-admin} --password ${CLICKHOUSE_PASSWORD:-admin123} \
  --multiquery < clickhouse/init/01_tables.sql

echo "Verifying ClickHouse..."
docker compose exec -T clickhouse clickhouse-client \
  -u admin --password admin123 \
  -q "SELECT name FROM system.tables WHERE database='logistics'"

echo "Connector status:"
curl -s http://localhost:9003/connectors/postgres-cdc/status | jq .

echo ""
echo "All services running!"
echo "  Dashboard:    http://localhost:9000"
echo "  ClickHouse:   http://localhost:9004"
echo "  Kafka:        localhost:9002"
echo "  PostgreSQL:   localhost:9001"
echo "  Generator writing every ${CREATE_DATA_INTERVAL:-5}s"
