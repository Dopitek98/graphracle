The Docker database image installs pgvector alongside Apache AGE. On first
startup, `init.sql` enables AGE, `pg_trgm`, and `vector` in the configured
database:

```sh
docker compose up --build
```

The init script runs only when PostgreSQL initializes an empty data volume. To
apply it to an existing database, run the statements from `init.sql` manually.
AGE must also be loaded and added to the search path for each connection:

```sql
LOAD 'age';
SET search_path = ag_catalog, "$user", public;
```
