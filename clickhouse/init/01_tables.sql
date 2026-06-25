CREATE DATABASE IF NOT EXISTS logistics;

-- ===== PACKAGES PIPELINE =====

-- 1. Kafka queue table (ephemeral)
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
SETTINGS
    kafka_broker_list = 'kafka:9092',
    kafka_topic_list = 'cdc.public.packages',
    kafka_group_name = 'ch_logistics_packages',
    kafka_format = 'JSONEachRow',
    kafka_num_consumers = 2,
    kafka_thread_per_consumer = 1;

-- 2. Target MergeTree table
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

-- 3. Materialized View (bridge)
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
