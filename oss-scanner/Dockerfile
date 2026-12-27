# Master Console: the image Anthropic's OSS Scanner builds, and an offline run of the test suite.
#
# Master Console is plain Node.js with no npm dependencies and no build step. The image needs Node,
# Git (the test runner lists its files with git, and many tests make throwaway repositories) and
# the checkout. Everything is fetched while this file builds. After that nothing needs the network:
# the suite starts no AI tool and calls no service, and a test that looks for a provider's
# command-line tool skips when the tool is absent. tini is the first process in the container, so the
# processes a test stops are reaped and not left as zombies that look alive.
#
# The supported build is from a clean clone of the repository, as the scanner builds it. Built from a working
# folder, .dockerignore keeps .env files, local run records (runtime/, .claude/runtime/) and local settings out.
# The folder's git history is copied in with the checkout: build from a working folder only for your own use.
#
# Check it the way the scanner runs it, from the repository root:
#   docker build -f oss-scanner/Dockerfile -t master-console-scan .
#   docker run --rm --network none master-console-scan                      # the whole suite
#   docker run --rm --network none master-console-scan mc-security-tests    # hooks, dispatch, install and update only
FROM node:24-bookworm
ENV DEBIAN_FRONTEND=noninteractive \
    CI=true \
    NO_UPDATE_NOTIFIER=1
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git tini \
    && rm -rf /var/lib/apt/lists/*

# Scanner contract: the checkout lives inside the image, at /src.
COPY . /src
WORKDIR /src

# Git settings for every user in the image. The tests commit in throwaway repositories, so they
# need an identity, and the checkout may be owned by another user than the one running the tests.
# The runner asks git which files exist, so a build context that arrives without its .git folder
# gets a one-commit repository of its own.
RUN git config --system user.name "Master Console scan" \
    && git config --system user.email "scan@example.invalid" \
    && git config --system init.defaultBranch main \
    && git config --system core.autocrlf false \
    && git config --system --add safe.directory '*' \
    && if [ ! -d .git ]; then git init -q . && git add -A && git commit -q -m "scan snapshot"; fi

# The security-relevant tests on their own: the guard hooks, provider dispatch, and the installer
# and updater.
RUN printf '%s\n' \
      '#!/bin/sh' \
      'set -eu' \
      'cd /src' \
      'files=$(git ls-files "scripts/hooks/*.test.js" "scripts/dispatch/*.test.js" "scripts/dispatch-*.test.js" "scripts/mc/*.test.js" "scripts/mc-setup*.test.js" | paste -sd, -)' \
      'exec node scripts/checks/run-tests.js --files "$files"' \
      > /usr/local/bin/mc-security-tests \
    && chmod +x /usr/local/bin/mc-security-tests

# One cheap test proves the image works; if it fails, the build fails.
RUN node scripts/checks/run-tests.js --files scripts/hooks/merge-guard.test.js

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "scripts/checks/run-tests.js"]
