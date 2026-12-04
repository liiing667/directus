---
'@directus/api': patch
---

Fixed MCP OAuth authorization callbacks being replayable. Authorization codes, PKCE challenges, and state are now consumed once per authorization request, so replaying a callback can no longer mint a second authorization code.
