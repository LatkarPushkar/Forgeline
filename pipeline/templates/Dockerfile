# Environment for a Forgeline task on __REPO_NAME__.
# Builds the repository at the recorded base commit, with its own test runner and test dependencies.
# Everything is installed at build time, so the tests never need the network.
FROM __BASE_IMAGE__

RUN apt-get update \
 && apt-get install -y --no-install-recommends __APT__ \
 && rm -rf /var/lib/apt/lists/*

ARG BASE_COMMIT=__BASE_COMMIT__
WORKDIR /app
RUN git clone __REPO_URL__ /app \
 && git checkout --detach "$BASE_COMMIT" \
 && git config --global user.email "task@forgeline.local" \
 && git config --global user.name "forgeline" \
 && git config --global --add safe.directory /app

RUN __INSTALL__
