-- Replication user for Debezium
CREATE ROLE debezium WITH REPLICATION LOGIN PASSWORD 'debezium';
GRANT CONNECT ON DATABASE logistics TO debezium;
GRANT USAGE ON SCHEMA public TO debezium;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO debezium;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO debezium;
GRANT CREATE ON DATABASE logistics TO debezium;

-- Main packages table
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

CREATE INDEX idx_packages_status ON packages(status);
CREATE INDEX idx_packages_courier ON packages(courier_id);
CREATE INDEX idx_packages_updated ON packages(updated_at);

-- Tracking events (immutable status change log)
CREATE TABLE IF NOT EXISTS tracking_events (
    event_id        BIGSERIAL PRIMARY KEY,
    package_id      BIGINT NOT NULL REFERENCES packages(package_id),
    tracking_number VARCHAR(20) NOT NULL,
    status          VARCHAR(30) NOT NULL,
    location        VARCHAR(100) NOT NULL,
    notes           TEXT,
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_tracking_package ON tracking_events(package_id);
CREATE INDEX idx_tracking_time ON tracking_events(created_at);
