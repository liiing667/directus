---
'@directus/app': patch
---

Fixed dashboard panels showing stale counts after changing a saved filter and keeping cached data
after collection read access was revoked. Filter values, panel queries/aggregations and the
permission snapshot now share a single version that invalidates the panel cache, discards stale
in-flight responses, and reloads every widget when permissions change.
