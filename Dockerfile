ARG AGE_IMAGE=apache/age:release_PG18_1.8.0

FROM ${AGE_IMAGE} AS pgvector-build

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       build-essential \
       ca-certificates \
       git \
       postgresql-server-dev-18 \
    && update-ca-certificates \
    && git clone --branch v0.8.1 --depth 1 https://github.com/pgvector/pgvector.git /tmp/pgvector \
    && make -C /tmp/pgvector \
    && make -C /tmp/pgvector install \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

FROM ${AGE_IMAGE}

COPY --from=pgvector-build /usr/lib/postgresql/18/lib/vector.so /usr/lib/postgresql/18/lib/vector.so
COPY --from=pgvector-build /usr/share/postgresql/18/extension/vector* /usr/share/postgresql/18/extension/
