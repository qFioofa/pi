---
description: Analyze a slow PostgreSQL query
argument-hint: "[query or symptom]"
---
Use the `postgres-safety` skill.

Query or symptom: ${@:-the one described in the current request}

If a database is reachable, run `EXPLAIN (ANALYZE, BUFFERS)` via `psql`
(read-only). Otherwise inspect the schema/migrations and reason from indexes.

Report: bottleneck, evidence, proposed index or rewrite, expected improvement,
and write/storage cost. No DDL or writes without explicit approval.
