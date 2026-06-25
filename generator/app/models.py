"""
Package status and type enumerations.

These enums define the core domain model for the CDC PoC logistics data
generator.  They are intentionally kept as standalone enums (not SQLAlchemy
mapped objects) because this PoC uses raw psycopg2 — the enums serve as
in-memory type-safe constants that mirror the PostgreSQL enum constraints
defined in postgres/init/01_schema.sql.

Why str enums instead of plain str constants:
  - str enums inherit from both str and Enum, so they can be passed directly
    into psycopg2 parameterised queries (e.g. status.value still produces a
    plain string for the PostgreSQL text/enum column).
  - They provide IDE autocompletion and prevent typos (writing
    PackageStatus.CREATED is checked at parse-time, a bare "created" is not).
  - They are iterable (list(PackageStatus)) — used in the generator loop to
    randomly select package types and to build the status flow state machine.
  - The string values are intentionally lowercase/underscored to match the
    PostgreSQL native enum style, which keeps Debezium's emitted Kafka
    messages clean and human-readable.

These enums travel the full CDC pipeline:
  Python → PostgreSQL column → Debezium pgoutput plugin → Kafka topic →
  ClickHouse ReplacingMergeTree → Next.js dashboard query.
Keeping value representations stable and self-documenting at every layer is
critical for a PoC where multiple engineers will trace data end-to-end.
"""

from enum import Enum


# ---------------------------------------------------------------------------
# PackageStatus  —  lifecycle state machine for a logistics package
# ---------------------------------------------------------------------------
class PackageStatus(str, Enum):
    """
    Tracks where a package is in its delivery lifecycle.

    This is the primary column that CDC consumers monitor: every status
    transition produces a row in `tracking_events` (via Debezium's
    before/after state capture) AND updates the `packages` row that the
    downstream ClickHouse ReplacingMergeTree deduplicates.

    Terminal states (DELIVERED, FAILED, RETURNED) have empty transition
    lists in STATUS_FLOW (see data.py) — once a package reaches one of
    these, the generator stops advancing it.  This simulates real-world
    finality: you don't re-deliver a returned package without a new
    shipment record.
    """

    # Order created in the system, awaiting courier pickup.
    # In real logistics this maps to "shipment label printed, not yet
    # handed to courier".  Selected as 70% of new inserts.
    CREATED = "created"

    # Courier has physically collected the package from the sender.
    # First transition from CREATED — validates that Debezium emits
    # the full before/after for the first status change.
    PICKED_UP = "picked_up"

    # Package is moving between logistics hubs (sorting centres,
    # transit warehouses).  This is the longest-lived status and
    # produces the most CDC events — excellent for stress-testing
    # Kafka throughput and ClickHouse MERGE operations.
    IN_TRANSIT = "in_transit"

    # Package has arrived at the destination city hub and is assigned
    # to a delivery driver.  Last mutable status before terminal states.
    # Important for the dashboard's "packages arriving today" KPI.
    OUT_FOR_DELIVERY = "out_for_delivery"

    # Successfully delivered to the receiver.  Terminal.
    # Moved to this state, the generator stops tracking the package
    # (it's excluded from the pending-packages fetch in main.py).
    # ClickHouse uses this for the "avg delivery time" aggregate.
    DELIVERED = "delivered"

    # Delivery attempt failed (wrong address, receiver unavailable,
    # refused).  Terminal in this PoC, though real systems may retry.
    # Tests that the CDC pipeline handles "negative" outcomes correctly
    # in funnel and z-score anomaly queries.
    FAILED = "failed"

    # Package returned to sender.  Terminal.
    # Tests that Debezium correctly captures this distinct terminal
    # state separately from FAILED — the dashboard funnel query
    # (windowFunnel) must differentiate these.
    RETURNED = "returned"


# ---------------------------------------------------------------------------
# PackageType  —  physical packaging categories
# ---------------------------------------------------------------------------
class PackageType(str, Enum):
    """
    Categorises the physical form factor of the shipment.

    Each type maps to a distinct weight range in PACKAGE_TYPE_WEIGHTS
    (data.py), which drives realistic shipping cost calculation.

    These five types were chosen to span the full range of logistics
    operations seen at Indonesian couriers (JNE, J&T, SiCepat, etc.):
    from thin document envelopes through to industrial pallets.  The
    variety ensures the ClickHouse dashboard can demonstrate GROUP BY
    aggregation across a categorical dimension with meaningful skew.

    Using a str enum (not int) makes the Kafka messages self-describing:
    a Debezium message contains "package_type":"pallet", which an
    analyst can read without a lookup table — important for a PoC
    where the audience may not have access to the source code.
    """

    # Paper envelope: letters, invoices, certificates.  Lightest category.
    DOCUMENT = "document"

    # Shoebox-sized parcel.  Typical for e-commerce small items.
    SMALL_BOX = "small_box"

    # Standard courier box (~30x20x10 cm).  The most common type.
    MEDIUM_BOX = "medium_box"

    # Larger box for bulkier items.  Heavier shipping costs.
    LARGE_BOX = "large_box"

    # Industrial / freight pallet.  Heaviest, highest cost.
    PALLET = "pallet"
