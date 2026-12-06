# Environment for a Forgeline task on python-humanize/humanize.
# Builds the repository at the recorded base commit, with its own test runner and test dependencies.
# Everything is installed at build time, so the tests never need the network.
FROM python:3.12-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*

ARG BASE_COMMIT=a95004512dde4e8f0269946bb4af754382347441
WORKDIR /app
RUN git clone https://github.com/python-humanize/humanize.git /app \
 && git checkout --detach "$BASE_COMMIT" \
 && git config --global user.email "task@forgeline.local" \
 && git config --global user.name "forgeline" \
 && git config --global --add safe.directory /app

RUN pip install --no-cache-dir -e ".[tests]"
