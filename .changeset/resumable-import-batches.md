---
'@directus/api': minor
'@directus/types': minor
---

Added resumable import batches with a durable per-row ledger. CSV and JSON imports now commit each row
independently, keep the import report, collection count and export snapshot reconciled after a partial
failure, and retry only the failed or pending rows. Rows that already succeeded are reused instead of
created again, so retrying a corrected file no longer duplicates data.
