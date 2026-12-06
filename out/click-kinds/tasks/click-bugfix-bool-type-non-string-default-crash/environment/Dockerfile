# Environment for a Forgeline task on pallets/click.
# Builds the repository at the recorded base commit, with its own test runner and test dependencies.
# Everything is installed at build time, so the tests never need the network.
FROM python:3.12-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates less \
 && rm -rf /var/lib/apt/lists/*

ARG BASE_COMMIT=cf19179e8e2fd54c601378cec9e0d21bb12b6fb1
WORKDIR /app
RUN git clone https://github.com/pallets/click.git /app \
 && git checkout --detach "$BASE_COMMIT" \
 && git config --global user.email "task@forgeline.local" \
 && git config --global user.name "forgeline" \
 && git config --global --add safe.directory /app

RUN pip install --no-cache-dir -e . "pytest==8.4.1"
