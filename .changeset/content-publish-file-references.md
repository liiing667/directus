---
'@directus/api': minor
'@directus/app': minor
'@directus/system-data': patch
'@directus/errors': patch
---

Fixed restoration of column-backed many-to-one file references from revisions and content versions, so a historical cover image is rolled back together with the other content fields. Content promotion now coordinates the item update, file reference write, publish revision, and per-item publish sequence in one transaction boundary; stale concurrent publishes are retained as recoverable publish conflicts with list/resolve endpoints and a revisions sidebar action.
