# Local checks for the security migrations

A small stand-in for the ludo-backend schema (only the tables and functions the migrations touch) plus checks that
each fix holds. Runs on any local PostgreSQL 15+; it never touches the live project.

```
createdb tk_test
psql -d tk_test -f supabase/tests/mock_schema.sql
for f in supabase/migrations/*.sql; do psql -d tk_test -v ON_ERROR_STOP=1 -f "$f"; done
psql -d tk_test -t -f supabase/tests/checks.sql
```

Every `ERROR:` line in the output is an attack being refused; each section's heading says what should happen.
