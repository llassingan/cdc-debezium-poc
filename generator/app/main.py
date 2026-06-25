import logging
import os
import random
import time

import psycopg2
from psycopg2 import errors as pg_errors

from .data import CITIES, COURIERS, PACKAGE_TYPE_WEIGHTS, RECEIVER_NAMES, SENDER_NAMES, STATUS_FLOW
from .models import PackageStatus, PackageType

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(message)s",
    datefmt="%Y-%m-%dT%H:%M:%S",
)
logger = logging.getLogger("generator")


def _env(key, default=None):
    value = os.environ.get(key)
    if value is not None:
        return value
    if default is not None:
        return default
    raise ValueError(f"Missing required environment variable: {key}")


def _env_int(key, default=None):
    return int(_env(key, default))


def _env_float(key, default=None):
    return float(_env(key, default))


def tracking_number():
    return "TRK-" + format(random.getrandbits(32), "08x")


def _weight_for(package_type):
    lo, hi = PACKAGE_TYPE_WEIGHTS[package_type]
    return random.randint(lo, hi)


def connect_db(config):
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


def _insert_package(conn, cur):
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


def _update_package(conn, cur, pending):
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


def main():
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


def _run_iteration(conn, config):
    amount = config["amount"]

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

        conn.commit()
        logger.info(
            "Iteration complete: %d inserts, %d updates, %d pending remain",
            inserts,
            updates,
            len(pending),
        )
    except Exception:
        conn.rollback()
        raise
    finally:
        cur.close()

    time.sleep(config["interval"])


if __name__ == "__main__":
    main()
