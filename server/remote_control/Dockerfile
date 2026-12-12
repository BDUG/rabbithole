# Build with a trusted base selected by immutable digest, for example:
#   docker build --build-arg BASE_IMAGE='python:3.12-slim@sha256:<verified digest>' ...
ARG BASE_IMAGE
FROM ${BASE_IMAGE}

USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      bash build-essential ca-certificates cmake cargo git make nodejs npm python3 python3-pip python3-venv rustc \
 && rm -rf /var/lib/apt/lists/*

ENV HOME=/tmp \
    PYTHONDONTWRITEBYTECODE=1
WORKDIR /workspace
CMD ["python3", "--version"]
