# M2-10: the `just deploy-check` image. Lints the deploy files without installing anything on the laptop.
#   docker build -t just-us-deploy-check:local deploy/check
FROM python:3.13-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends shellcheck \
  && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir cfn-lint==1.64.0
WORKDIR /work
