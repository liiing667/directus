---
'@directus/api': patch
'@directus/app': patch
---

Tied cached dashboard filters, aggregation results and exports to a shared permissions version that rotates on permission changes, and refreshed all dashboard widgets when permissions are revoked so stale data is no longer shown
