The Docker database image installs pgvector alongside Apache AGE. On first
startup, `init.sql` enables AGE, `pg_trgm`, and `vector` in the configured
database:

```sh
docker compose up --build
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
