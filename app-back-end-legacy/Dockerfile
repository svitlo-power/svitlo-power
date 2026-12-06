# Build stage
FROM python:3.12-slim AS builder

WORKDIR /app

# Install system dependencies
RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    && rm -rf /var/lib/apt/lists/*

# Copy shared package first
COPY shared/python /shared/python
# `--no-build-isolation` uses the setuptools/wheel installed above rather than
# downloading a build backend from PyPI: the self-hosted runner's index is not
# always reachable, and a build must not fail on that (`from versions: none`).
RUN pip install --no-cache-dir setuptools wheel \
    && pip install --no-cache-dir --no-build-isolation -e /shared/python

# Copy requirements
COPY app-back-end-legacy/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy app code
COPY app-back-end-legacy/app/ ./app/
COPY app-back-end-legacy/tests/ ./tests/
COPY app-back-end-legacy/run.py .

# Final stage
FROM python:3.12-slim

WORKDIR /app

# Install system dependencies
RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    && rm -rf /var/lib/apt/lists/*

# Copy installed packages from builder
COPY --from=builder /usr/local/lib/python3.12/site-packages /usr/local/lib/python3.12/site-packages
COPY --from=builder /usr/local/bin /usr/local/bin

# Copy shared python for test service
COPY --from=builder /shared/python /shared/python

# Copy app code
COPY app-back-end-legacy/app/ ./app/
COPY app-back-end-legacy/tests/ ./tests/
COPY app-back-end-legacy/run.py .

# Embed version
ARG VERSION=0000.00.00
RUN echo "${VERSION}" > /app/VERSION

# Expose port
EXPOSE 8000

# Run the application
CMD ["python", "run.py"]