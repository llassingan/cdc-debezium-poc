"""
Deterministic data pools for the package generator.

This module provides the realistic reference data that makes the synthetic
logistics data feel authentic while staying fully deterministic (given a
fixed RANDOM_SEED).  Every list and dict here was chosen to exercise specific
CDC pipeline behaviours that the downstream ClickHouse dashboard queries.

Design principles for CDC PoC testing:
  - Real-world Indonesian data (cities, courier brands) so that dashboard
    users see familiar names — the PoC is meant to be demoed to stakeholders.
  - Weighted distributions (Jakarta 10x) to create natural skew that
    ClickHouse aggregation queries can surface, rather than uniform
    distributions that make every GROUP BY look flat and uninteresting.
  - A state-machine STATUS_FLOW that mimics real courier lifecycles so the
    Debezium UPDATE events form a realistic temporal pattern — this matters
    for the windowFunnel() and WITH FILL time-series queries.
  - Cardinality-tuned lists: enough distinct values to make uniqCombined()
    approximations non-trivial, but small enough that the PoC runs on modest
    hardware without ballooning the ClickHouse MergeTree.
"""

from .models import PackageStatus, PackageType


# =============================================================================
# CITIES  —  Indonesian logistics hubs with Jakarta skew
# =============================================================================

# 60 total entries with Jakarta repeated 10 times for ~16.7% probability.
#
# WHY 60 cities:
#   This gives enough cardinality for the ClickHouse uniqCombined(HLL)
#   approximate-count query to show meaningful results (not just "3 cities"
#   which would be a trivial hash-set).  At the same time, 60 is small enough
#   that the ReplacingMergeTree FINAL deduplication doesn't slow down
#   with excessive partition fragmentation on consumer hardware.
#
# WHY Jakarta weighted 10x:
#   A real Indonesian logistics network has enormous volume concentrated in
#   Jabodetabek (Jakarta + satellite cities).  Without this skew, every city
#   would appear at ~1.7% — the dashboard's heatmap or top-N queries would
#   show a flat bar chart, which is visually useless for a demo.  With 10x
#   Jakarta, the "top origin/destination" query naturally shows Jakarta
#   dominating, just as it would in production data.  This also tests that
#   ClickHouse aggregation ORDER BY works correctly on skewed distributions.
#
# WHY a flat list instead of a dict with weights:
#   random.choice() on a flat list is simple, deterministic with a seed,
#   and avoids importing numpy just for weighted sampling.  The list is
#   small enough (60 entries = 480 bytes) that the memory overhead of
#   duplication is negligible compared to adding a dependency.
#
# NOTE: The satellite cities (Depok, Bekasi, Bogor, Tangerang) are included
# separately (not weighted) because they appear naturally in the Jabodetabek
# cluster — the Jakarta weight covers the hub, and satellites provide
# intra-metro variety for the "sender_city != receiver_city" pattern.
CITIES = [
    "Jakarta", "Jakarta", "Jakarta", "Jakarta", "Jakarta",
    "Jakarta", "Jakarta", "Jakarta", "Jakarta", "Jakarta",
    "Surabaya", "Bandung", "Medan", "Semarang", "Makassar",
    "Palembang", "Tangerang", "Depok", "Bekasi", "Bogor",
    "Yogyakarta", "Malang", "Surakarta", "Denpasar", "Batam",
    "Pekanbaru", "Balikpapan", "Padang", "Pontianak", "Manado",
    "Banjarmasin", "Samarinda", "Tasikmalaya", "Cirebon", "Serang",
    "Tegal", "Purwokerto", "Jambi", "Bengkulu", "Ambon",
    "Kupang", "Mataram", "Palu", "Kendari", "Gorontalo",
    "Jayapura", "Sorong", "Manokwari", "Bandar Lampung", "Palangkaraya",
    "Kediri", "Madiun", "Probolinggo", "Mojokerto", "Sukabumi",
    "Binjai", "Pematangsiantar", "Tarakan", "Singkawang", "Tanjungpinang",
]


# =============================================================================
# COURIERS  —  20 Indonesian courier brands with integer IDs
# =============================================================================

# WHY 20 couriers:
#   Exactly 20 provides enough cardinality for the ClickHouse windowFunnel
#   query (which groups by courier_name) to show meaningful differences
#   between couriers.  With only 3-5 couriers, the funnel would look nearly
#   identical for each.  With 20, random variation creates natural-looking
#   performance differences — some couriers will have more DELIVERED packages
#   simply because random.choice() picked them more often on that seed.
#
# WHY explicit integer IDs (courier_id column):
#   Debezium emits column values as they appear in PostgreSQL.  Having an
#   explicit numeric ID alongside the name lets the ClickHouse dashboard
#   demonstrate both uniqCombined(courier_id) and GROUP BY courier_name
#   queries — two different aggregation strategies that produce the same
#   result.  This validates that Debezium correctly captures integer columns
#   (not just text) and that ClickHouse type inference handles them.
#
# WHY tuple (id, name) instead of a dict:
#   random.choice() on a list of tuples returns the whole tuple, so one
#   call gives both the ID and the name — no secondary lookup.  This keeps
#   the hot path (_insert_package) to a single random call.
#
# WHY these specific brands:
#   These are the top courier companies in Indonesia by shipment volume
#   (JNE, J&T, SiCepat lead).  Using real brand names makes the dashboard
#   immediately legible to Indonesian stakeholders without a translation
#   layer.  The mix includes traditional couriers (Pos Indonesia, TIKI),
#   modern express (GoSend, GrabExpress), and freight specialists (Sentral
#   Cargo, DHL) — reflecting the actual market segmentation.
COURIERS = [
    (1, "JNE Express"),
    (2, "J&T Express"),
    (3, "SiCepat Ekspres"),
    (4, "Anteraja"),
    (5, "Pos Indonesia"),
    (6, "TIKI"),
    (7, "Ninja Xpress"),
    (8, "Lion Parcel"),
    (9, "Wahana Prestasi"),
    (10, "Pandu Logistics"),
    (11, "Indah Logistik"),
    (12, "SAP Express"),
    (13, "ID Express"),
    (14, "Paxel"),
    (15, "GoSend"),
    (16, "GrabExpress"),
    (17, "Lalamove"),
    (18, "Borzo"),
    (19, "Sentral Cargo"),
    (20, "DHL Express Indonesia"),
]


# =============================================================================
# STATUS_FLOW  —  finite state machine for package lifecycle transitions
# =============================================================================

# WHY a state machine instead of random status assignment:
#   A real package never jumps directly from CREATED → DELIVERED without
#   passing through intermediate states.  If we randomly assigned any status
#   to any package, Debezium would capture physically impossible transitions.
#   The downstream ClickHouse windowFunnel() would then produce nonsense
#   (e.g. packages appearing to skip steps), which defeats the purpose of
#   demonstrating funnel analytics.  The state machine guarantees temporal
#   realism: every UPDATE event follows a valid logistics workflow.
#
# WHY lists of valid next-states:
#   Each status has a curated list of legal successors.  This creates
#   branching at every step — for example, IN_TRANSIT can go to
#   OUT_FOR_DELIVERY (normal path), FAILED (damaged in transit), or RETURNED
#   (RTS — return to sender).  At the PoC scale the generator picks these
#   uniformly, so roughly ⅓ of IN_TRANSIT packages fail or get returned,
#   which provides enough "failure" rows for the dashboard's anomaly
#   detection (z-score panel) to have variance — pure successful deliveries
#   would produce a flat line with zero anomalies.
#
# WHY empty lists for terminal states:
#   DELIVERED, FAILED, and RETURNED have [] as their transition lists.
#   The generator's UPDATE path checks this before choosing a next status
#   (see _update_package in main.py: if not next_statuses, return False).
#   This naturally prevents re-transitioning terminal packages.  It also
#   matches the SQL query in _run_iteration that only fetches rows where
#   status NOT IN (DELIVERED, FAILED, RETURNED) — the empty list and the
#   SQL filter are two redundant guards, which is intentional for a PoC
#   where database drift could otherwise cause infinite UPDATE loops.
#
# WHY a dict keyed by PackageStatus enum members:
#   PackageStatus enum members are hashable and identity-comparable.
#   Using them as dict keys means the lookup in _update_package is O(1)
#   and type-safe — if someone adds a new status to the enum but forgets
#   to add it to STATUS_FLOW, the .get() fallback to [] silently handles
#   the missing key by treating it as terminal.  This is defensive
#   programming for an educational PoC that may be extended by others.
STATUS_FLOW = {
    PackageStatus.CREATED: [PackageStatus.PICKED_UP, PackageStatus.FAILED],
    PackageStatus.PICKED_UP: [PackageStatus.IN_TRANSIT, PackageStatus.FAILED],
    PackageStatus.IN_TRANSIT: [
        PackageStatus.OUT_FOR_DELIVERY,
        PackageStatus.FAILED,
        PackageStatus.RETURNED,
    ],
    PackageStatus.OUT_FOR_DELIVERY: [
        PackageStatus.DELIVERED,
        PackageStatus.FAILED,
        PackageStatus.RETURNED,
    ],
    PackageStatus.DELIVERED: [],
    PackageStatus.FAILED: [],
    PackageStatus.RETURNED: [],
}


# =============================================================================
# PACKAGE_TYPE_WEIGHTS  —  weight ranges (grams) per package type
# =============================================================================

# WHY weight ranges per type:
#   Different package types have different physical weight ranges in real
#   logistics.  A DOCUMENT (envelope) never weighs 50 kg, and a PALLET
#   never weighs 50 g.  Assigning a uniform weight range to all types would
#   make the shipping_cost column meaningless — in real systems, cost is
#   a function of weight × distance.  While this PoC doesn't implement a
#   full cost model, having realistic weight ranges means the dashboard's
#   AVG(weight_g) GROUP BY package_type query shows the expected monotonic
#   progression (documents < small boxes < pallets).
#
# WHY these specific ranges (in grams):
#   - DOCUMENT:    50-500g   — a few sheets to a thick document bundle
#   - SMALL_BOX:   500-2000g — typical e-commerce small-item package
#   - MEDIUM_BOX:  2000-10000g — standard courier box, the workhorse range
#   - LARGE_BOX:   10000-30000g — furniture/appliance-sized
#   - PALLET:      30000-100000g — freight/industrial shipments
#   These ranges create a natural 2-3 order-of-magnitude spread in the
#   weight column, which exercises ClickHouse's numeric aggregation
#   (SUM, AVG, STDDEV) across wide value ranges — important for the
#   z-score anomaly panel where you want real variance.
#
# WHY tuple (min, max) instead of named fields:
#   The caller (_weight_for) unpacks as `lo, hi = range` and calls
#   random.randint(lo, hi).  A simple tuple keeps the data structure
#   inline and avoids a namedtuple/dataclass that would add visual
#   noise for a 5-entry lookup table.
PACKAGE_TYPE_WEIGHTS = {
    PackageType.DOCUMENT: (50, 500),
    PackageType.SMALL_BOX: (500, 2000),
    PackageType.MEDIUM_BOX: (2000, 10000),
    PackageType.LARGE_BOX: (10000, 30000),
    PackageType.PALLET: (30000, 100000),
}


# =============================================================================
# SENDER_NAMES & RECEIVER_NAMES  —  realistic Indonesian personal names
# =============================================================================

# WHY 30 names in each pool (not 3, not 300):
#   30 is the sweet spot for this PoC:
#   - Enough cardinality that random.choice() produces visible variety in
#     the dashboard (you'll see different names each refresh).
#   - Not so many that every row has a unique sender, which would make
#     GROUP BY sender_name queries return 1-row-per-group (useless for
#     aggregation demos).
#   - 30 names × 60 cities ≈ 1,800 unique (sender_name, sender_city)
#     combos — plenty for uniqCombined() to compute a non-trivial
#     HyperLogLog approximation.
#
# WHY separate sender and receiver pools:
#   In real logistics, the same person might be both a sender and receiver
#   in different transactions, but a single package never has the same
#   sender and receiver.  Using two independent pools gives a natural
#   ~3% overlap (1/30 * 1/30 ≈ 0.1% per name pair, times 30 names ≈ 3%)
#   which is realistic — occasionally someone sends a package to a
#   namesake.  The pools are the same size so each lookup is identically
#   simple (random.choice on a flat list).
#
# WHY flat lists again:
#   Same rationale as CITIES — no need for weighted sampling when we want
#   uniform distribution across names.  Simplicity over cleverness.
SENDER_NAMES = [
    "Budi Santoso", "Siti Nurhaliza", "Ahmad Fauzi", "Dewi Lestari",
    "Rudi Hartono", "Lina Marlina", "Hendra Gunawan", "Mega Wati",
    "Agus Salim", "Rina Susanti", "Doni Prasetyo", "Fitri Handayani",
    "Irfan Hakim", "Rini Anggraini", "Dedi Kurniawan", "Putri Ayu",
    "Tono Supriyadi", "Yanti Hermawan", "Rizky Ramadhan", "Nia Kurniasih",
    "Aditya Nugroho", "Maya Puspita", "Bayu Setiawan", "Indah Permata",
    "Eko Wahyudi", "Citra Kirana", "Fajar Sidik", "Wulan Sari",
    "Dimas Ardian", "Ratna Dewi",
]

RECEIVER_NAMES = [
    "Andi Pratama", "Sri Wahyuni", "Bambang Susilo", "Rina Aprilia",
    "Dian Permana", "Tuti Hartati", "Roni Saputra", "Lilis Karlina",
    "Cahyo Nugroho", "Ani Rahmawati", "Ferry Irawan", "Sari Indah",
    "Gilang Ramadhan", "Novi Amalia", "Hadi Sucipto", "Desi Ratnasari",
    "Slamet Riyadi", "Yuni Astuti", "Rangga Mahendra", "Winda Safitri",
    "Riko Hermansyah", "Tari Kurnia", "Iwan Setiawan", "Mira Damayanti",
    "Angga Wirawan", "Bella Safira", "Dika Pratama", "Vina Oktavia",
    "Reza Firmansyah", "Sinta Amelia",
]
