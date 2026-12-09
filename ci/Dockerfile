# Fork-sync CI image. opencode is on PATH. The job runs this container with
# the runner network so egress matches the runner:
#   LLM Hub  https://llm-server.llmhub.t-systems.net
#   Langfuse https://llmops.telekom.de
ARG BUN_VERSION=1.3.14
FROM oven/bun:${BUN_VERSION}-debian

ENV CI=true

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    git \
    git-lfs \
    curl \
    ca-certificates \
    unzip \
    zip \
    npm \
    jq \
    make \
    g++ \
    python3 \
  && rm -rf /var/lib/apt/lists/* \
  && git lfs install --system \
  && git config --global --add safe.directory '*'

ARG OPENCODE_CLI_VERSION=1.17.20
RUN npm install -g opencode-ai@${OPENCODE_CLI_VERSION} \
  && command -v opencode \
  && opencode --version

WORKDIR /work
