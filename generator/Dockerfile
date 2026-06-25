# =============================================================================
# CDC PoC Data Generator  —  Dockerfile
# =============================================================================
#
# This container runs the synthetic logistics data generator that feeds the
# PostgreSQL → Debezium → Kafka → ClickHouse CDC pipeline.
#
# WHY python:3.12-slim (not alpine, not bullseye):
#   - slim is ~50 MB vs alpine's ~20 MB, but psycopg2-binary ships a
#     manylinux2014 wheel that works out of the box on Debian-based slim
#     images.  Alpine requires compiling psycopg2 from source (needs gcc,
#     musl-dev, postgresql-dev), which bloats the image with build deps.
#   - 3.12 is the current stable Python when this PoC was built.  Using a
#     specific minor version (not 3 or 3.12-slim) ensures reproducibility:
#     a future Python 3.13 won't unexpectedly break psycopg2-binary.
#
# WHY COPY requirements.txt first, then pip install, then COPY app/:
#   Docker layer caching: requirements.txt changes far less often than
#   application code.  If requirements.txt hasn't changed, `pip install`
#   is cached — subsequent builds only copy the updated app/ code, making
#   rebuilds near-instant.  This is the standard Docker multi-stage install
#   pattern (even without multi-stage builds, layer ordering matters).
#
# WHY --no-cache-dir:
#   pip's cache directory stores downloaded wheels.  In a container, we
#   only install once per build — the cache is dead weight that bloats
#   the image by ~50 MB.  --no-cache-dir keeps the image lean.
#
# WHY python -m app.main (not python app/main.py):
#   -m app.main runs the `app` package's `main` module, which enables
#   relative imports (from .data import ...).  Running main.py directly
#   would fail because Python treats it as a top-level script, not a
#   package member.
#
# WHY no EXPOSE, no HEALTHCHECK, no USER:
#   The generator is a background worker, not a network service.  It
#   doesn't listen on any port, so EXPOSE is meaningless.  Docker Compose
#   healthchecks are defined in docker-compose.yml for service-level
#   monitoring.  The generator runs as root in the container (the PoC
#   default) because it only needs filesystem access to /app — no
#   sensitive host mounts.

FROM python:3.12-slim

WORKDIR /app

# Install dependencies first for Docker layer caching.
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy application code (layer changes on every code edit).
COPY app/ app/

CMD ["python", "-m", "app.main"]
