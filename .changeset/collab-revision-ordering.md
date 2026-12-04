---
'@directus/app': patch
'@directus/api': patch
'@directus/types': patch
---

Fixed collaborative editing broadcasts overwriting newer field values with late stale events, and fixed confirmed collab saves falling back to an older revision after refresh

Collaborative update messages are now ordered by a room-scoped monotonic counter that is persisted in shared memory, and save messages carry the persisted revision so out-of-order events for older revisions are ignored. Confirmed values are re-read through the regular item endpoint and synced to the content baseline consumed outside the collaboration room.
