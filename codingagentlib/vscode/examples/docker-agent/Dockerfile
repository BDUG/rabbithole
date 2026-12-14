# Default base for an isolated RabbitHole command agent.
# Build with a reviewed, digest-pinned base image and pin the resulting image
# by digest before using it with RabbitHole's isolated-agent command.
ARG BASE_IMAGE=debian:bookworm-slim
FROM ${BASE_IMAGE}

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git nodejs npm python3 python3-pip \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 1000 --shell /usr/sbin/nologin agent

WORKDIR /workspace
USER 1000:1000
ENTRYPOINT ["/bin/sh"]
