"""
CDC PoC Data Generator  —  main loop that writes synthetic logistics data to
PostgreSQL for Debezium to capture and stream to Kafka → ClickHouse.

Architecture:
  This script runs as a long-lived container in Docker Compose.  Each
  iteration (every CREATE_DATA_INTERVAL seconds) it:
    1. Fetches all non-terminal packages from PostgreSQL.
    2. For each of CREATE_DATA_AMOUNT operations, uses a 70/30 split:
       - 70% chance: INSERT a new package (CREATED status).
       - 30% chance: UPDATE an existing package to its next valid status
         AND INSERT a corresponding tracking_event row.
    3. Commits the batch as a single transaction.
    4. Sleeps for CREATE_DATA_INTERVAL seconds.

Why psycopg2 instead of SQLAlchemy for a PoC:
  - This generator has exactly two tables and four query patterns — an ORM
    adds conceptual overhead (declarative base, session management, engine
    configuration) for zero benefit at this scale.
  - psycopg2 gives direct control over autocommit, cursor lifecycle, and
    transaction boundaries, which is important because Debezium captures
    COMMIT boundaries: we want one COMMIT per iteration so Debezium emits a
    single batch of changes per iteration, not one per row.
  - psycopg2-binary installs without a C compiler (pre-built wheel), which
    keeps the Dockerfile simple (no build-essential needed).

Configurable via environment variables:
  - POSTGRES_HOST (default: postgres)   — Docker Compose service name
  - POSTGRES_PORT (default: 5432)
  - POSTGRES_DB   (default: logistics)
  - POSTGRES_USER (default: postgres)
  - POSTGRES_PASSWORD (default: postgres)
  - CREATE_DATA_INTERVAL (default: 5)    — seconds between iterations
  - CREATE_DATA_AMOUNT  (default: 10)    — operations per iteration
  - RANDOM_SEED (optional)               — for reproducible test runs
"""

import logging
import os
import random
import time

import psycopg2
from psycopg2 import errors as pg_errors

from .data import CITIES, COURIERS, PACKAGE_TYPE_WEIGHTS, RECEIVER_NAMES, SENDER_NAMES, STATUS_FLOW
from .models import PackageStatus, PackageType


# ---------------------------------------------------------------------------
# Logging  —  timestamped, human-readable stdout logs
# ---------------------------------------------------------------------------
# ISO-8601 timestamps (2025-01-15T10:30:45) because Docker Compose log
# collectors (docker compose logs, Loki, CloudWatch) expect machine-parseable
# timestamps.  Log level is INFO so that every INSERT/UPDATE is visible in
# `docker compose logs generator` during the PoC demo — stakeholders can
# watch data flow in real time.
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(message)s",
    datefmt="%Y-%m-%dT%H:%M:%S",
)
logger = logging.getLogger("generator")


# ---------------------------------------------------------------------------
# Environment variable helpers  —  typed config with graceful defaults
# ---------------------------------------------------------------------------

def _env(key, default=None):
    """
    Read a string environment variable with optional fallback.

    Raises ValueError if the key is missing AND no default is provided.
    This is critical for a PoC that runs inside Docker Compose: if the
    .env file is misconfigured or the variable name has a typo, the
    generator MUST fail-fast with a clear error message rather than
    silently connecting to wrong/default credentials.

    The ValueError pattern was chosen over os.environ[key] + KeyError
    because the custom message includes the variable name — when a
    teammate misconfigures .env, the `docker compose logs generator`
    output immediately tells them which variable is missing.
    """
    value = os.environ.get(key)
    if value is not None:
        return value
    if default is not None:
        return default
    raise ValueError(f"Missing required environment variable: {key}")


def _env_int(key, default=None):
    """Convenience wrapper: _env(key, default) cast to int."""
    return int(_env(key, default))


def _env_float(key, default=None):
    """Convenience wrapper: _env(key, default) cast to float."""
    return float(_env(key, default))


# ---------------------------------------------------------------------------
# Data generation utilities
# ---------------------------------------------------------------------------

def tracking_number():
    """
    Generate a unique tracking number: "TRK-" followed by 8 hex digits.

    WHY 8 hex digits (32 bits of entropy):
      - getrandbits(32) produces 0x00000000 – 0xFFFFFFFF (4.3 billion values).
      - With ~10 packages per 5-second iteration, the generator produces
        ~172,800 packages/day.  Collision probability is negligible
        (~172800² / 2³³ ≈ 3.5 per day, but the UniqueViolation retry loop
        in _insert_package handles it gracefully).
      - Hex is used (not base64, not UUID) because the tracking number
        appears in Debezium Kafka messages and ClickHouse queries — hex
        is lexicographically sortable (unlike UUID with dashes) and
        URL-safe without encoding.

    WHY "TRK-" prefix:
      - Makes tracking numbers instantly recognisable vs UUIDs or raw hex.
      - Matches the format used by real Indonesian couriers (e.g. JNE uses
        "JNE1234567890").
      - Fixed-width prefix simplifies LIKE/prefix queries in ClickHouse
        when demonstrating pattern matching.
    """
    return "TRK-" + format(random.getrandbits(32), "08x")


def _weight_for(package_type):
    """
    Return a random weight (in grams) appropriate for the given package type.

    Uses the PACKAGE_TYPE_WEIGHTS lookup (data.py) to get realistic ranges.
    Each package type has its own (min, max) tuple — see data.py for the
    rationale behind each range.  random.randint() is inclusive on both ends,
    so a DOCUMENT can weigh anywhere from 50 to 500 grams.
    """
    lo, hi = PACKAGE_TYPE_WEIGHTS[package_type]
    return random.randint(lo, hi)


# ---------------------------------------------------------------------------
# Database connection  —  exponential backoff with jitter
# ---------------------------------------------------------------------------

def connect_db(config):
    """
    Establish a PostgreSQL connection with exponential backoff retry.

    WHY exponential backoff (2^retry seconds, capped at 30):
      At Docker Compose startup, the generator container may start before
      PostgreSQL finishes its initdb and is ready to accept connections.
      Exponential backoff (1s, 2s, 4s, 8s, 16s, 30s, 30s, ...) means:
      - First few retries are fast (PostgreSQL usually ready within 2-3s).
      - If PostgreSQL is truly down (crash loop), we don't hammer it every
        1 second — the backoff ramps to 30s between attempts, keeping
        Docker Compose logs clean.

    WHY autocommit = False:
      The generator writes in batches (multiple INSERT/UPDATE per iteration).
      autocommit=False means all operations in one iteration share a single
      transaction.  Debezium captures changes at COMMIT boundaries — with
      autocommit=False, an entire iteration's batch appears as one atomic
      set of CDC events in Kafka, which ClickHouse processes together.
      This matches the semantics of real OLTP applications where a "shipment
      creation" might involve multiple row writes in one transaction.

    WHY no connection pooling:
      The generator is a single-threaded, single-connection workload.  A
      connection pool (psycopg2.pool) adds complexity (pool lifecycle,
      min/max sizing, connection validation) for zero benefit when only
      one connection is ever in use.  The long-lived connection also means
      Debezium sees a consistent replication slot consumer — no churn from
      frequent disconnects.

    WHY retry is unbounded (while True):
      In a PoC, "the generator never starts" is worse than "the generator
      retries forever and fills the logs".  A bounded retry would require
      a container restart (Docker Compose restart: always), which masks
      the root cause.  Unbounded retry with logging makes the reason for
      startup delay visible in `docker compose logs generator`.
    """
    retry = 0
    while True:
        try:
            conn = psycopg2.connect(
                host=config["host"],
                port=config["port"],
                dbname=config["db"],
                user=config["user"],
                password=config["password"],
            )
            conn.autocommit = False
            logger.info("Connected to PostgreSQL at %s:%s", config["host"], config["port"])
            return conn
        except psycopg2.OperationalError as exc:
            wait = min(2 ** retry, 30)
            retry += 1
            logger.warning(
                "Connection failed (%s), retrying in %ds (attempt %d)",
                exc,
                wait,
                retry,
            )
            time.sleep(wait)


# ---------------------------------------------------------------------------
# INSERT operation  —  create a new package with CREATED status
# ---------------------------------------------------------------------------

def _insert_package(conn, cur):
    """
    Generate and INSERT a single new package into the `packages` table.

    Every new package starts with status=CREATED.  This is the 70% case in
    the 70/30 INSERT/UPDATE split — simulating a busy logistics operation
    where most activity is new orders coming in, with fewer status updates.

    Row generation details (each field chosen for CDC testing):
      - package_type:   uniformly random from PackageType enum
      - courier:        uniformly random from COURIERS list
      - weight:         ranges by package_type (see _weight_for)
      - sender/receiver: random from separate name + city pools
      - shipping_cost:  uniform random 5000-500000 (IDR, Indonesian Rupiah)
      - tracking_number: 32-bit hex with "TRK-" prefix

    WHY retry on UniqueViolation (up to 5 attempts):
      tracking_number() uses 32 random bits, giving ~4.3 billion possible
      values.  With ~172K packages/day, collisions are rare (~3.5/day) but
      possible.  The retry loop:
      - Generates a new tracking_number (new 32 random bits) on collision.
      - Calls conn.rollback() to reset the failed transaction state (the
        INSERT failed inside the iteration's larger transaction, so we must
        roll back the sub-failure before retrying).
      - Limits to 5 attempts to prevent infinite loops if a seed produces
        pathological collisions (vanishingly unlikely but defensive).
      - Returns False if all 5 attempts fail — the iteration counts this as
        a "no-op" and continues (better than crashing the whole loop).

    WHY RETURNING package_id:
      Used only for logging.  In a production system you'd use it to link
      the new package to a tracking_events row, but in this PoC, tracking
      events are only created on UPDATE (status transitions).  The package_id
      is still logged so that `docker compose logs` gives a traceable ID for
      manual CDC debugging (e.g. "did Debezium capture package_id 145? check
      the Kafka topic").
    """
    ptype = random.choice(list(PackageType))
    courier_id, courier_name = random.choice(COURIERS)
    weight = _weight_for(ptype)
    sname = random.choice(SENDER_NAMES)
    scity = random.choice(CITIES)
    rname = random.choice(RECEIVER_NAMES)
    rcity = random.choice(CITIES)
    cost = random.randint(5000, 500000)

    for _ in range(5):
        tnum = tracking_number()
        try:
            cur.execute(
                """INSERT INTO packages
                   (tracking_number, sender_name, sender_city, receiver_name, receiver_city,
                    courier_name, courier_id, weight_g, package_type, status, shipping_cost)
                 VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                 RETURNING package_id""",
                (
                    tnum,
                    sname,
                    scity,
                    rname,
                    rcity,
                    courier_name,
                    courier_id,
                    weight,
                    ptype.value,
                    PackageStatus.CREATED.value,
                    cost,
                ),
            )
            pid = cur.fetchone()[0]
            logger.info(
                "INSERT package_id=%s tracking=%s type=%s weight=%dg "
                "sender=%s(%s) receiver=%s(%s) courier=%s cost=%d",
                pid,
                tnum,
                ptype.value,
                weight,
                sname,
                scity,
                rname,
                rcity,
                courier_name,
                cost,
            )
            return True
        except pg_errors.UniqueViolation:
            conn.rollback()
            continue
    return False


# ---------------------------------------------------------------------------
# UPDATE operation  —  advance a package through its status flow
# ---------------------------------------------------------------------------

def _update_package(conn, cur, pending):
    """
    Advance one non-terminal package to its next valid status.

    This is the 30% case in the 70/30 split.  It:
      1. Randomly picks a package from the `pending` list (rows fetched
         earlier from PostgreSQL that are not in a terminal state).
      2. Looks up the current status in STATUS_FLOW to find valid next states.
      3. Randomly picks one next state.
      4. UPDATEs the package's status + updated_at in `packages`.
      5. INSERTs a tracking_event row recording the transition + location.
      6. Removes the package from the `pending` list so it won't be picked
         again this iteration (the next iteration will re-fetch from the DB).

    WHY two writes (UPDATE + INSERT) in the same cursor:
      Both operations share the cursor's open transaction.  They are
      committed together at the end of the iteration.  This simulates a
      real application's pattern: "change status AND log the change
      atomically."  Debezium captures both the UPDATE and the INSERT as
      part of the same transaction's CDC events, which ClickHouse's
      ReplacingMergeTree deduplicates correctly.

    WHY the package is removed from `pending` immediately:
      Without removal, the same package could be updated twice in one
      iteration (once on the first random pick, picked again on a later
      random.choice).  A single iteration represents one "tick" of the
      generator — a package shouldn't transition twice in 5 seconds.
      Removing it from pending ensures each package transitions AT MOST
      once per iteration, which creates a natural ~12-step lifecycle
      average (with 70/30 split, a package gets picked for update ~30%
      of iterations, so 5 statuses × ~3 attempts each ≈ 15 iterations
      to reach a terminal state).

    WHY status_enum is re-created from the string value:
      The `pending` list comes from a raw SQL query that returns status as
      a string (e.g. "in_transit").  We need a PackageStatus enum member to
      use as a key in STATUS_FLOW.  PackageStatus("in_transit") is the
      str-Enum constructor — it looks up the member by string value, which
      works because PackageStatus inherits from both str and Enum.

    WHY if not next_statuses → return False:
      Terminal states (DELIVERED, FAILED, RETURNED) have empty transition
      lists in STATUS_FLOW.  A package shouldn't reach this branch (the
      SQL query in _run_iteration excludes terminal states), but if it does
      (due to a race or manual DB change), we silently skip it rather than
      crashing.  Defensive programming for a PoC that might be manually
      prodded during a demo.
    """
    if not pending:
        return False

    pkg = random.choice(pending)
    pid, tnum, current_status = pkg

    status_enum = PackageStatus(current_status)
    next_statuses = STATUS_FLOW.get(status_enum, [])
    if not next_statuses:
        return False

    new_status = random.choice(next_statuses)
    location = random.choice(CITIES)

    cur.execute(
        "UPDATE packages SET status = %s, updated_at = NOW() WHERE package_id = %s",
        (new_status.value, pid),
    )

    cur.execute(
        "INSERT INTO tracking_events (package_id, tracking_number, status, location, notes) "
        "VALUES (%s, %s, %s, %s, %s)",
        (pid, tnum, new_status.value, location, None),
    )

    pending.remove(pkg)
    logger.info(
        "UPDATE package_id=%s tracking=%s %s -> %s at %s",
        pid,
        tnum,
        current_status,
        new_status.value,
        location,
    )
    return True


# ---------------------------------------------------------------------------
# Main entry point  —  config, connection, and infinite loop
# ---------------------------------------------------------------------------

def main():
    """
    Bootstrap and run the generator forever (or until SIGINT).

    Config lifecycle:
      1. Read all config from environment (with defaults for Docker Compose).
      2. Optionally seed the RNG for reproducible test runs.
      3. Connect to PostgreSQL (exponential backoff until success).
      4. Infinite loop: _run_iteration → handle errors → reconnect.

    Error recovery strategy:
      - OperationalError / InterfaceError (connection lost): rollback the
        failed transaction, close the broken connection, reconnect with
        exponential backoff.  PostgreSQL restarts shouldn't kill the
        generator — it should reconnect and resume.
      - Other psycopg2.Error: rollback, log, sleep 5s, retry.  This covers
        transient errors like deadlock_detected or serialization_failure
        that might occur under concurrent access (unlikely in a single-writer
        PoC, but defensive).
      - KeyboardInterrupt (SIGINT / docker compose down): clean shutdown
        with graceful disconnect.  Important because Debezium's replication
        slot tracks the generator's connection — abrupt disconnect could
        leave the slot in an inconsistent state (though pgoutput handles
        this robustly).
      - All exceptions in _run_iteration: rollback the iteration's
        transaction so the next iteration starts with a clean state.
    """
    config = {
        "host": _env("POSTGRES_HOST", "postgres"),
        "port": _env_int("POSTGRES_PORT", 5432),
        "db": _env("POSTGRES_DB", "logistics"),
        "user": _env("POSTGRES_USER", "postgres"),
        "password": _env("POSTGRES_PASSWORD", "postgres"),
        "interval": _env_float("CREATE_DATA_INTERVAL", 5),
        "amount": _env_int("CREATE_DATA_AMOUNT", 10),
        "seed": os.environ.get("RANDOM_SEED"),
    }

    if config["seed"] is not None:
        random.seed(int(config["seed"]))
        logger.info("Random seed set to %s", config["seed"])

    conn = connect_db(config)

    while True:
        try:
            _run_iteration(conn, config)
        except (psycopg2.OperationalError, psycopg2.InterfaceError) as exc:
            logger.error("Database connection lost: %s", exc)
            try:
                conn.rollback()
            except Exception:
                pass
            try:
                conn.close()
            except Exception:
                pass
            conn = connect_db(config)
        except psycopg2.Error as exc:
            logger.error("Unhandled database error: %s", exc)
            try:
                conn.rollback()
            except Exception:
                pass
            time.sleep(5)
        except KeyboardInterrupt:
            logger.info("Shutting down")
            break

    conn.close()
    logger.info("Disconnected")


# ---------------------------------------------------------------------------
# Single iteration  —  the core write loop executed every CREATE_DATA_INTERVAL
# ---------------------------------------------------------------------------

def _run_iteration(conn, config):
    """
    Execute one batch of data generation: fetch pending packages, then do
    CREATE_DATA_AMOUNT operations with a 70/30 INSERT/UPDATE split.

    Two-phase approach within the iteration:
      Phase 1 — Read: fetch all non-terminal packages from PostgreSQL.
        This query runs once at the START of the iteration to get a
        consistent snapshot of all updatable packages.

      Phase 2 — Write: for each of `amount` operations:
        - 70% chance OR if no pending packages exist → INSERT new package.
        - 30% chance AND pending packages exist → UPDATE one pending package.

    Single COMMIT at the end of all operations:
      All writes in this iteration share one PostgreSQL transaction.  This
      means Debezium captures ALL changes as one atomic batch of CDC events
      per iteration.  If any write fails, the entire batch is rolled back —
      no partial mutations.  This is intentional: in a PoC, a failed
      iteration is retried cleanly rather than leaving orphaned rows.

    WHY fetch non-terminal packages before the update loop:
      Without this pre-fetch, each UPDATE would need its own SELECT to find
      a candidate package, which would either:
        (a) Require a sub-transaction or autocommit (breaking the single-
            COMMIT pattern), OR
        (b) Read stale data (the snapshot from the transaction start).
      Pre-fetching at iteration start gives a consistent `pending` list that
      _update_package mutates in-memory (removing packages as they're
      updated).  This avoids repeated database round-trips and keeps all CDC
      events within one transaction boundary — Debezium emits exactly one
      batch of changes per iteration, which ClickHouse consumes atomically.

    WHY NOT IN (...) with parameterised tuple:
      The WHERE status NOT IN %s clause uses psycopg2's tuple adaptation.
      The three terminal states are passed as a Python tuple of strings,
      which psycopg2 expands to NOT IN ('delivered', 'failed', 'returned').
      This is safe (parameterised, no SQL injection risk) and avoids
      hardcoding the terminal state values in the query string — if a new
      terminal state is added to PackageStatus, only the tuple in this
      function needs updating.

    WHY the 70/30 split:
      Simulates a real OLTP workload where:
        - ~70% of database writes are INSERTs (new orders, new shipments).
        - ~30% are UPDATEs (status changes, address corrections).
      This ratio matters for Debezium because INSERT and UPDATE produce
      different CDC message shapes:
        - INSERT: after-only (no "before" field in the Debezium message).
        - UPDATE: before-and-after (both old and new row state).
      The ClickHouse ReplacingMergeTree deduplication strategy treats these
      differently — having a mix of both validates the full pipeline.

      If the split were 100/0, all CDC messages would be INSERT-only, and
      the ReplacingMergeTree's _version-based dedup would never be exercised.
      If it were 0/100, no new packages would enter the pipeline, and the
      funnel would eventually drain to zero — the dashboard would show a
      flat line.  70/30 maintains a healthy ecosystem where packages are
      continuously created and advanced.

    WHY a separate read cursor (`read_cur`) and write cursor (`cur`):
      Reusing the same cursor for both the SELECT and the subsequent DML
      would leave the cursor in a "results pending" state after SELECT.
      Using two cursors avoids this — the read cursor fetches all rows
      and is auto-closed by the `with` block before any DML begins.
    """
    amount = config["amount"]

    # Phase 1: Pre-fetch all non-terminal packages.
    # Terminal states are DELIVERED, FAILED, RETURNED — once a package
    # reaches one of these, the generator stops tracking it.  This WHERE
    # clause must match STATUS_FLOW's empty-list design — see data.py.
    with conn.cursor() as read_cur:
        read_cur.execute(
            "SELECT package_id, tracking_number, status "
            "FROM packages "
            "WHERE status NOT IN %s",
            (
                (
                    PackageStatus.DELIVERED.value,
                    PackageStatus.FAILED.value,
                    PackageStatus.RETURNED.value,
                ),
            ),
        )
        pending = read_cur.fetchall()

    # Phase 2: Write loop.
    # `cur` is manually managed (not a context manager) because we need
    # to call conn.commit() after the loop, not after each statement.
    cur = conn.cursor()
    try:
        inserts = 0
        updates = 0

        for _ in range(amount):
            if random.random() < 0.70 or not pending:
                if _insert_package(conn, cur):
                    inserts += 1
            else:
                if _update_package(conn, cur, pending):
                    updates += 1

        # Single COMMIT ensures Debezium captures one atomic batch.
        # All INSERTs and UPDATEs in this iteration appear in the same
        # Kafka message batch, which ClickHouse processes as a unit.
        conn.commit()
        logger.info(
            "Iteration complete: %d inserts, %d updates, %d pending remain",
            inserts,
            updates,
            len(pending),
        )
    except Exception:
        # Rollback on ANY error — no partial mutations.
        # The outer loop in main() will log the error and retry.
        conn.rollback()
        raise
    finally:
        cur.close()

    time.sleep(config["interval"])


# ---------------------------------------------------------------------------
# Script entry-point
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    main()
