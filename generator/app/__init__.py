"""
`generator.app`  —  CDC PoC synthetic logistics data generator

This package is the "source of truth" emitter in the CDC pipeline.
It writes realistic Indonesian logistics data (packages, tracking events)
directly to PostgreSQL using psycopg2 — no ORM, no framework, just raw SQL.

From here, Debezium (via pgoutput logical replication plugin) captures every
INSERT and UPDATE as CDC events, streams them to Kafka, where ClickHouse's
Kafka Engine ingests them into ReplacingMergeTree tables for the dashboard.

Module layout:
  models.py   —  PackageStatus and PackageType enums (the domain types)
  data.py     —  Deterministic reference pools (cities, couriers, names,
                 status flow transitions, weight ranges)
  main.py     —  Generator loop: connect → fetch pending → 70/30 insert/update
                 → commit → sleep → repeat forever

Why a package instead of a flat script:
  - Docker's `python -m app.main` requires a package with __init__.py.
  - data.py and models.py are imported as relative modules (from .data ...).
  - Keeps the models and data pools independently testable without running
    the full generator loop.
  - The package boundary is also where we'd add a pyproject.toml or
    conftest.py if tests were added later — no structural change needed.
"""
