The Docker database image installs pgvector alongside Apache AGE. On first
startup, `init.sql` enables AGE, `pg_trgm`, and `vector` in the configured
database:

```sh
docker compose --env-file src/.env up --build
```

Ollama is accessible from Windows at `http://127.0.0.1:11434` through a
loopback-only proxy. Ollama itself remains on an internal Docker network. After
changing the Compose configuration, recreate the proxy from WSL:

```sh
docker compose up -d --no-deps ollama-proxy
```

Check the connection from Windows PowerShell:

```powershell
Invoke-RestMethod http://127.0.0.1:11434/api/tags
```

Set `OLLAMA_BASE_URL=http://127.0.0.1:11434` in the environment used to run the
application if `localhost` does not resolve to the IPv4 listener.

The init script runs only when PostgreSQL initializes an empty data volume. To
apply it to an existing database, run the statements from `init.sql` manually.
AGE must also be loaded and added to the search path for each connection:

```sql
LOAD 'age';
SET search_path = ag_catalog, "$user", public;
```

## Oracle sample schemas

Start the separate Oracle XE database with the HR, CO, and SH sample schemas:

```sh
docker compose -f docker-compose.oracle.yml up -d
```

On its first startup, the container downloads the
[Oracle sample schemas v23.3](https://github.com/oracle-samples/db-sample-schemas/releases/tag/v23.3)
and installs them in `XEPDB1`. The installer uses SQL\*Loader, included in the
image, to load the Sales History CSV files. Connect at `localhost:1521/XEPDB1`;
the schema users are `HR`, `CO`, and `SH`. Their default password is `OracleSample21`.
Set `ORACLE_PASSWORD` and `ORACLE_SAMPLE_SCHEMA_PASSWORD` in your environment
or a local `.env` file to override the database and schema passwords.

The init hook runs only on an empty `oracle_data` volume. If the volume already
exists or the first install failed (for example, with `ORA-20999`), run the
`up -d` command above to pick up the current configuration, wait for Oracle to
start, then run the installer manually. No volume reset or interactive prompts
are needed:

```sh
docker compose -f docker-compose.oracle.yml exec -T oracle-xe bash /container-entrypoint-initdb.d/02-install-sample-schemas.sh
```

The installer replaces the `HR`, `CO`, and `SH` schemas, including their data.
After it prints `Oracle sample schemas installed.`, refresh the connection in
DBeaver.

## Synthetic schema for Leiden

From the project directory, preview and then seed the Apache AGE graph:

```powershell
node generator\generate.js --dry-run
node generator\generate.js
```

The script reads `src/.env` and uses `DB_POSTGRES_GRAPH_NAME` (default: `oracle_graph`).
It adds 600 `Table` nodes and 1,800 `Column` nodes to the `SYNTHETIC_INDUSTRY`
namespace without changing the existing HR schema. Rerunning refreshes that
synthetic namespace without adding duplicates. No SQL tables or rows are created.

The six domains (automotive, logistics, clients, data extraction, reporting, and
payments) each have 100 tables and are connected by six cross-domain foreign keys.
The `domain` property records the intended grouping for comparison with Leiden;
it is not an input to clustering. For a table-level Leiden graph, map foreign-key
endpoints to their owning tables and collapse each forward/reverse pair into one
undirected edge. The domains can contain smaller communities.
