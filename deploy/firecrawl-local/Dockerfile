# Firecrawl Local has no published image, so it is built from crates.io. Chromium comes from
# Debian, and a cached apt layer keeps the old one: the workflows build the `runtime` stage
# without cache (local-refresh.yml every week). By hand: `docker compose build --pull --no-cache`.
FROM rust:1-bookworm@sha256:ee8a3230f0354f37138a93947f3e75893448215e160623e125340aa2da114b1d AS build
RUN cargo install firecrawl-local --version 0.1.1 --locked --root /out

FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c AS runtime
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates chromium curl fonts-liberation jq \
  && apt-get clean \
  && rm -r /var/lib/apt/lists/*
COPY --from=build /out/bin/firecrawl-local /usr/local/bin/firecrawl-local
COPY --chmod=0755 healthcheck.sh /usr/local/bin/healthcheck
RUN useradd --create-home --uid 10001 firecrawl
USER firecrawl
ENTRYPOINT ["firecrawl-local"]
