#!/bin/bash

(
set -eu

: "${ORACLE_PASSWORD:?ORACLE_PASSWORD is required}"
: "${SAMPLE_SCHEMA_PASSWORD:?SAMPLE_SCHEMA_PASSWORD is required}"

work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT
cd "$work_dir"

curl --fail --location --silent --show-error --retry 3 \
  "https://github.com/oracle-samples/db-sample-schemas/archive/refs/tags/v23.3.tar.gz" \
  -o db-sample-schemas.tar.gz
tar -xzf db-sample-schemas.tar.gz --strip-components=1

service='//localhost:1521/XEPDB1'
connection="system/${ORACLE_PASSWORD}@$service"

install_schema() {
  # ACCEPT ... HIDE needs a terminal to read one line at a time.
  sed -i '/^ACCEPT pass /s/ HIDE[[:space:]]*$//' "$1"
  sqlplus -L -s "$connection" "@$1" <<SQLPLUS
$SAMPLE_SCHEMA_PASSWORD
USERS
YES
SQLPLUS
}

echo "Installing Oracle HR sample schema..."
install_schema human_resources/hr_install.sql
echo "Installing Oracle CO sample schema..."
install_schema customer_orders/co_install.sql
echo "Installing Oracle SH sample schema..."
(
  cd sales_history
  export SH_CONNECT="sh/\"${SAMPLE_SCHEMA_PASSWORD}\"@$service"
  cat > load-csv.sh <<'SH'
#!/bin/bash
set -eu
if ! sqlldr userid="$SH_CONNECT" table="$1" data="$2" csv=with_embedded \
  field_names=first_ignore date_format=YYYY-MM-DD characterset=AL32UTF8 \
  external_table=not_used silent=feedback; then
  touch load-failed
  if [[ -f "$1.log" ]]; then cat "$1.log" >&2; fi
  exit 1
fi
SH

  # SH uses SQLcl-only LOAD commands; run the equivalent loads before it enables constraints.
  sed -i -e '/^SET LOAD /d' -e 's/^LOAD /HOST bash load-csv.sh /' sh_populate.sql
  install_schema sh_install.sql
  test ! -e load-failed
)

sqlplus -L -s "$connection" <<'SQL'
WHENEVER SQLERROR EXIT FAILURE
SET FEEDBACK OFF
DECLARE
  actual NUMBER;
BEGIN
  SELECT COUNT(*) INTO actual FROM hr.employees;
  IF actual <> 107 THEN
    RAISE_APPLICATION_ERROR(-20001, 'Unexpected HR.EMPLOYEES row count: ' || actual);
  END IF;
  SELECT COUNT(*) INTO actual FROM co.orders;
  IF actual <> 1950 THEN
    RAISE_APPLICATION_ERROR(-20001, 'Unexpected CO.ORDERS row count: ' || actual);
  END IF;
  SELECT COUNT(*) INTO actual FROM sh.sales;
  IF actual <> 918843 THEN
    RAISE_APPLICATION_ERROR(-20001, 'Unexpected SH.SALES row count: ' || actual);
  END IF;
END;
/
EXIT SUCCESS
SQL

echo "Oracle sample schemas installed."
)
