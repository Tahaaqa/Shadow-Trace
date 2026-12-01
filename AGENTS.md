# ShadowTrace

Educational digital identity investigation platform. Synthetic data by default.
The full spec is ShadowTrace_Architecture.md. Read it before any task. It is the source of truth.

## Locked stack (NEVER change)

- Backend: Node.js + Express + TypeScript (strict) in /backend. NOT NestJS.
- Database: MongoDB + Mongoose.
- Frontend: Angular (standalone components, TypeScript strict) in /frontend.
- Auth: JWT access token (15m) + rotating refresh token in HttpOnly cookie.
- Deploy: Docker Compose.

## Rules

- Only do what the current prompt asks. No extra features, files or libraries.
- NEVER add a dependency that the prompt does not name. Ask first.
- NEVER change a schema from section 5 of the spec. Ask first.
- NEVER delete files without asking.
- NEVER call real OSINT providers (SpiderFoot, IntelOwl, Maigret, HIBP) until told.
- NEVER put secrets or API keys in the frontend. NEVER log passwords or tokens.
- Enforce every permission in the Node API. Angular guards are UX only.
- After each step, write: DONE: <what was completed> and TEST: <exact command>.
- If the same error happens twice, STOP and report it. Do not loop.
