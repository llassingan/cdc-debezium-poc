# Logistics CDC Dashboard — Debezium PoC

Real-time logistics tracking dashboard powered by Change Data Capture (CDC). Demonstrates PostgreSQL → Kafka → ClickHouse streaming pipeline with an analytics dashboard built on Next.js 14.

## Architecture

```
┌──────────────┐     ┌───────────┐     ┌───────┐     ┌─────────────┐     ┌────────────┐
│  Python Gen  │────▶│ PostgreSQL │────▶│ Kafka │────▶│  ClickHouse │────▶│  Next.js   │
│  (logistics) │     │  (OLTP)   │CDC  │       │     │   (OLAP)    │SQL  │ Dashboard  │
└──────────────┘     └───────────┘     └───────┘     └─────────────┘     └────────────┘
                           ▲                 ▲
                      Debezium          KRaft mode
                      Connect           (no ZK)
```

**Data Flow**: Python generator writes package/tracking events → PostgreSQL → Debezium captures CDC changes → Kafka topics → ClickHouse Kafka Engine ingests → Materialized Views transform → Next.js dashboard queries ClickHouse via HTTP API.

## Stack

| Layer | Technology | Version |
|-------|-----------|---------|
| Data Generator | Python + psycopg2 | 3.12 |
| OLTP Database | PostgreSQL (wal_level=logical) | 16 Alpine |
| CDC Connector | Debezium Connect (pgoutput) | 3.5 |
| Message Broker | Apache Kafka (KRaft, no ZooKeeper) | 4.0 |
| OLAP Database | ClickHouse (Kafka Engine + MVs) | 24.8 |
| Dashboard | Next.js App Router + Recharts | 14 |
| Container Runtime | Docker Compose | 3.8 |

## Dashboard Preview

The dashboard showcases seven ClickHouse analytical features:

| Panel | Feature | Description |
|-------|---------|-------------|
| **KPI Cards** | ReplacingMergeTree + FINAL | Total packages, in-transit, delivered, avg delivery time |
| **Time Series** | WITH FILL | Hourly delivery counts with zero-fill for gaps |
| **Funnel** | windowFunnel | Package lifecycle conversion per courier (created → delivered) |
| **Z-Score** | Window Functions | Rolling anomaly detection with ±2σ/±3σ bands |
| **Cardinality** | uniqCombined (HLL) | Approximate distinct counts for trackers, couriers, cities |
| **Performance** | system.query_log | Real-time query latency, memory, and row scan monitoring |
| **Auto-Refresh** | Toggle | 5-second polling for all panels, default OFF |

## Prerequisites

- Docker Engine 24+
- Docker Compose v2
- 8 GB RAM recommended (Kafka + ClickHouse are memory-hungry)
- Ports **9000–9005** available on host

## Quick Start

```bash
# 1. Clone and enter
git clone <repo-url> && cd cdc-debezium-poc

# 2. One-command bootstrap (starts all 6 services + registers CDC connector)
chmod +x setup.sh && ./setup.sh

# 3. Open dashboard
open http://localhost:9000
```

This will:
- Start PostgreSQL, Kafka (KRaft), Kafka Connect, ClickHouse, data generator, and dashboard
- Register the Debezium PostgreSQL CDC connector
- Initialize ClickHouse Kafka Engine tables and Materialized Views
- Begin generating synthetic logistics data every 5 seconds

## Port Map

| Service | Host Port | Internal Port |
|---------|-----------|---------------|
| Dashboard | **9000** | 3000 |
| PostgreSQL | **9001** | 5432 |
| Kafka | **9002** | 9092 |
| Kafka Connect | **9003** | 8083 |
| ClickHouse HTTP | **9004** | 8123 |
| ClickHouse Native | **9005** | 9000 |

All ports mapped to 9000–9010 range to avoid conflicts with other services on shared hosts.

## Services

### Data Generator (`generator/`)
Python app that simulates a logistics operation. Each cycle:
- 70% chance: creates a new package (INSERT into `packages`)
- 30% chance: advances an existing package to its next valid status (UPDATE `packages` + INSERT `tracking_events`)

Uses realistic Indonesian city names, courier companies, and status flows. Configurable via `CREATE_DATA_INTERVAL` and `CREATE_DATA_AMOUNT` env vars.

### PostgreSQL (`postgres/init/`)
Two tables with CDC-ready configuration:
- `packages` — main entity with status, courier, weight, shipping cost
- `tracking_events` — immutable status change log with location tracking

Replication slot and publication configured for `pgoutput` plugin.

### ClickHouse Pipeline (`clickhouse/init/`)
Two Kafka Engine tables feeding ReplacingMergeTree targets via Materialized Views:
- `packages_queue` → `packages_mv` → `packages` (with `_version` and `_deleted` columns)
- `tracking_events_queue` → `tracking_events_mv` → `tracking_events`

### Dashboard (`dashboard/`)
Next.js 14 App Router application with:
- **6 API routes** as ClickHouse query proxies (whitelist-validated parameters)
- **7 React components** with loading skeletons, error states, and empty data handling
- Recharts visualizations with dark theme
- Auto-refresh toggle (5s polling per component)

## Configuration

Copy `.env.example` to `.env` and adjust:

```env
CREATE_DATA_INTERVAL=5      # Seconds between generator batches
CREATE_DATA_AMOUNT=10       # Records per batch
POSTGRES_DB=logistics
CLICKHOUSE_DB=logistics
```

Default credentials are set for local development. Change in production.

## Project Structure

```
cdc-debezium-poc/
├── docker-compose.yml          # All 6 services
├── .env.example                # Environment variables template
├── setup.sh                    # One-shot bootstrap script
├── postgres/init/
│   └── 01_schema.sql           # Tables + replication setup
├── clickhouse/
│   ├── config.d/custom.xml     # Server memory/query limits
│   └── init/01_tables.sql      # Kafka engines + MVs + MergeTree
├── generator/                  # Python data generator
│   ├── Dockerfile
│   ├── requirements.txt
│   └── app/
│       ├── main.py             # Generator loop
│       ├── models.py           # Enums (PackageStatus, PackageType)
│       └── data.py             # Realistic data pools
└── dashboard/                  # Next.js 14 App Router
    ├── Dockerfile
    ├── package.json
    ├── tsconfig.json           # strict:true + extra strict flags
    ├── .eslintrc.json          # no-explicit-any:error
    └── src/
        ├── lib/clickhouse.ts   # ClickHouse HTTP client
        ├── app/
        │   ├── layout.tsx
        │   ├── page.tsx        # Dashboard shell
        │   └── api/            # 6 API route handlers
        └── components/         # 7 dashboard components
```

## Verification

After running `./setup.sh`, verify the pipeline:

```bash
# All services healthy
docker compose ps

# Data generator producing records
docker compose logs generator | tail -5

# Kafka topics created
docker compose exec kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 --list

# Debezium connector running
curl -s http://localhost:9003/connectors/postgres-cdc/status | jq .

# ClickHouse receiving data
docker compose exec clickhouse clickhouse-client -u admin --password admin123 \
  -q "SELECT count() FROM logistics.packages FINAL"
```
