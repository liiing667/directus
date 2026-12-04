---
'@directus/api': patch
'@directus/app': patch
---

Fixed scheduled flows repeating ambiguous DST slots by adding IANA timezone configuration, a persistent schedule version and timezone-aware cursor claims, and status checks before each flow operation so pausing prevents queued and subsequent steps from running. Added a schedule plan panel with the next run, cursor slot, and persisted claim count.
