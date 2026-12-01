# ShadowTrace — Technical Architecture

> A digital identity investigation platform that visualizes how usernames, emails, and domains connect, and estimates potential exposure using authorized public data and synthetic identities.

---

## 1. Project Overview

ShadowTrace lets a user investigate an identity they own or are authorized to assess. The system collects findings from OSINT sources, normalizes them into entities and relationships, and renders an interactive investigation graph in Angular.

The platform does not simply return a list. It answers three questions:

1. **What is exposed?** — emails, usernames, domains, public profiles, breach signals.
2. **How is it connected?** — shared usernames, reused emails, linked domains, common attributes.
3. **How has it changed?** — new findings, removed findings, and changes in exposure score over time.

### Core Features

- Digital footprint graph with clickable nodes and relationship details
- Exposure score with category breakdowns and confidence levels
- Investigation timeline showing discovery and change events
- Privacy recommendations mapped to specific findings
- Investigation history for comparing scans over time
- Role-based access for investigators, analysts, and administrators

---

## 2. Technology Stack

| Layer | Technology | Purpose |
|---|---|---|
| Frontend | Angular | SPA, dashboard, graph visualization, investigation timeline |
| Graph rendering | `ngx-graph` or Cytoscape.js | Node-edge visualization and interactive graph layout |
| Backend | Node.js + Express or NestJS | API gateway, orchestration, normalization, scoring |
| Database | MongoDB + Mongoose | Flexible storage for entities, relationships, findings, and scans |
| Authentication | JWT | Stateless access tokens and role-based authorization |
| OSINT collection | SpiderFoot REST API | Domain, email, IP, and username discovery |
| Enrichment | IntelOwl REST API | Threat intelligence and reputation context |
| Username lookup | Maigret wrapper (FastAPI) | Cross-platform username correlation |
| Breach exposure | Have I Been Pwned API | Email breach signals |
| Deployment | Docker Compose | Reproducible local and demo environment |

---

## 3. High-Level Architecture

```text
┌─────────────────────────────────────────────────────────────┐
│                        Angular SPA                          │
│  Dashboard │ Graph View │ Timeline │ Reports │ Admin Panel  │
└───────────────────────────┬─────────────────────────────────┘
                            │ HTTPS + JWT
┌───────────────────────────▼─────────────────────────────────┐
│                     Node.js API Gateway                     │
│  Auth │ Investigations │ Graph │ Scoring │ Reports │ Admin  │
└───────────────┬─────────────────────────────┬───────────────┘
                │                             │
┌───────────────▼──────────────┐  ┌───────────▼───────────────┐
│      OSINT Orchestrator      │  │   Scoring & Graph Engine  │
│  Scan jobs, retries, cache   │  │  Normalize, dedupe, score │
└───────┬───────────┬──────────┘  └───────────┬───────────────┘
        │           │                         │
┌───────▼─────┐ ┌───▼────────┐                │
│ SpiderFoot  │ │  IntelOwl  │                │
│ REST API    │ │  REST API  │                │
└─────────────┘ └────────────┘                │
        │                                      │
┌───────▼────────────┐                         │
│ Maigret Wrapper    │                         │
│ FastAPI + CLI      │                         │
└───────┬────────────┘                         │
        │                                      │
┌───────▼──────────────────────────────────────▼───────────────┐
│                         MongoDB                              │
│ users │ investigations │ entities │ edges │ findings │ scans │
└──────────────────────────────────────────────────────────────┘
```

---

## 4. Main Components

### 4.1 Angular Frontend

The frontend is a single-page application organized into feature modules:

- **Auth module** — login, token refresh, route guards, role handling.
- **Investigation module** — create an investigation, select input type, start a scan.
- **Graph module** — render entities as nodes and relationships as edges; support zoom, drag, filtering, and node inspection.
- **Timeline module** — display discovery events and changes chronologically.
- **Report module** — exposure score, category breakdown, recommendations, export.
- **Admin module** — user management, source configuration, audit logs.

The graph should use a focused layout rather than showing every node at once. Start with the seed identity at the center, expand one hop at a time, and lazy-load neighbors when a node is clicked.

### 4.2 Node.js API Gateway

The backend is the only component allowed to communicate with OSINT providers. Responsibilities:

- Authenticate requests and enforce role permissions.
- Validate and sanitize investigation inputs.
- Create scan jobs and track their status.
- Call external APIs with rate limiting, retries, and timeouts.
- Normalize provider responses into a common data model.
- Deduplicate entities and relationships.
- Calculate exposure scores.
- Store audit events.
- Serve graph and report data to Angular.

### 4.3 OSINT Orchestrator

The orchestrator coordinates asynchronous collection:

1. Accept an investigation input: email, username, or domain.
2. Select the relevant collectors.
3. Start provider scans.
4. Poll or receive results.
5. Normalize each result into an `entity` or `finding`.
6. Infer relationships between entities.
7. Update scan status and store raw provider output for traceability.

Long-running scans should be handled as background jobs. The frontend polls `GET /api/scans/:id` or receives updates through Server-Sent Events.

### 4.4 Graph Engine

The graph engine converts normalized findings into nodes and edges.

- **Node** — a distinct entity such as an email, username, domain, profile, IP address, or breach.
- **Edge** — a relationship such as `USES_EMAIL`, `OWNS_DOMAIN`, `HAS_PROFILE`, or `FOUND_IN_BREACH`.
- **Confidence** — a score indicating how strongly the relationship is supported.
- **Provenance** — the source and timestamp for each relationship.

Deduplication is critical. The same username found by two providers should become one node with multiple evidence records, not two separate nodes.

### 4.5 Scoring Engine

The exposure score is a weighted model, not a simple count.

```text
Exposure Score =
  (Breach Severity × 0.35) +
  (Identity Linkability × 0.25) +
  (Data Sensitivity × 0.20) +
  (Public Visibility × 0.10) +
  (Recency × 0.10)
```

Each category is normalized to a 0–100 scale. The final score is also 0–100 and should include a confidence indicator.

Suggested bands:

- **0–24: Low** — limited public exposure.
- **25–49: Moderate** — some linkable identities or outdated findings.
- **50–74: High** — multiple linked identities or breach exposure.
- **75–100: Critical** — sensitive breach data plus strong identity linkage.

The score must be explainable. Every contribution should be traceable to a finding, and the UI should show why the score changed.

### 4.6 Timeline Engine

The timeline is generated from immutable events rather than overwriting findings.

Example events:

- `SCAN_STARTED`
- `ENTITY_DISCOVERED`
- `RELATIONSHIP_INFERRED`
- `BREACH_FOUND`
- `FINDING_REMOVED`
- `SCORE_CHANGED`
- `RECOMMENDATION_GENERATED`

This event history supports investigation comparisons and answers the question: “What changed since the last scan?”

---

## 5. Data Model

ShadowTrace uses MongoDB because identity data is irregular and relationship-heavy. The schema should separate stable entities from time-based findings.

### 5.1 `users`

```json
{
  "_id": "ObjectId",
  "email": "analyst@example.com",
  "passwordHash": "bcrypt-hash",
  "role": "investigator",
  "mfaEnabled": true,
  "createdAt": "ISODate",
  "lastLoginAt": "ISODate"
}
```

### 5.2 `investigations`

```json
{
  "_id": "ObjectId",
  "ownerId": "ObjectId",
  "label": "Personal exposure review",
  "inputType": "email",
  "inputValue": "user@example.com",
  "status": "completed",
  "createdAt": "ISODate",
  "completedAt": "ISODate"
}
```

### 5.3 `entities`

```json
{
  "_id": "ObjectId",
  "investigationId": "ObjectId",
  "type": "username",
  "value": "shadow_user",
  "normalizedValue": "shadow_user",
  "confidence": 0.92,
  "firstSeenAt": "ISODate",
  "lastSeenAt": "ISODate",
  "metadata": {}
}
```

### 5.4 `edges`

```json
{
  "_id": "ObjectId",
  "investigationId": "ObjectId",
  "fromEntityId": "ObjectId",
  "toEntityId": "ObjectId",
  "relationship": "HAS_PROFILE",
  "confidence": 0.88,
  "evidenceIds": ["ObjectId"],
  "firstSeenAt": "ISODate"
}
```

### 5.5 `findings`

```json
{
  "_id": "ObjectId",
  "investigationId": "ObjectId",
  "entityId": "ObjectId",
  "category": "breach",
  "severity": "high",
  "title": "Email found in public breach dataset",
  "source": "hibp",
  "sourceUrl": "https://example.com",
  "confidence": 0.95,
  "discoveredAt": "ISODate",
  "rawReference": "provider-record-id"
}
```

### 5.6 `scans`

```json
{
  "_id": "ObjectId",
  "investigationId": "ObjectId",
  "provider": "spiderfoot",
  "externalScanId": "abc123",
  "status": "running",
  "startedAt": "ISODate",
  "finishedAt": null,
  "error": null
}
```

### 5.7 `events`

```json
{
  "_id": "ObjectId",
  "investigationId": "ObjectId",
  "type": "SCORE_CHANGED",
  "payload": { "from": 42, "to": 58 },
  "createdAt": "ISODate"
}
```

### Recommended Indexes

```javascript
db.entities.createIndex({ investigationId: 1, type: 1, normalizedValue: 1 }, { unique: true });
db.edges.createIndex({ investigationId: 1, fromEntityId: 1, toEntityId: 1, relationship: 1 }, { unique: true });
db.findings.createIndex({ investigationId: 1, category: 1, discoveredAt: -1 });
db.events.createIndex({ investigationId: 1, createdAt: 1 });
```

---

## 6. API Design

### Authentication

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/auth/register` | Create an account |
| POST | `/api/auth/login` | Authenticate and issue tokens |
| POST | `/api/auth/refresh` | Rotate refresh token and issue a new access token |
| POST | `/api/auth/logout` | Revoke the refresh token |
| GET | `/api/auth/me` | Return the current user and role |

### Investigations

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/investigations` | Create a new investigation |
| GET | `/api/investigations` | List the current user's investigations |
| GET | `/api/investigations/:id` | Get investigation details |
| DELETE | `/api/investigations/:id` | Delete an investigation and its data |
| POST | `/api/investigations/:id/scan` | Start a scan |
| GET | `/api/investigations/:id/graph` | Return nodes and edges |
| GET | `/api/investigations/:id/timeline` | Return chronological events |
| GET | `/api/investigations/:id/report` | Return score, findings, and recommendations |

### Admin

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/admin/users` | List users |
| PATCH | `/api/admin/users/:id/role` | Change a user role |
| GET | `/api/admin/audit-logs` | View security-relevant events |
| GET | `/api/admin/sources` | View provider configuration status |

---

## 7. JWT Authentication and Authorization

ShadowTrace uses short-lived access tokens and rotating refresh tokens.

### Token Strategy

- **Access token** — 10–15 minute lifetime, sent in the `Authorization: Bearer <token>` header.
- **Refresh token** — 7–30 day lifetime, stored in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie.
- **Refresh rotation** — every refresh issues a new refresh token and invalidates the previous one.
- **Reuse detection** — if an old refresh token is used again, revoke the entire session family.

### Access Token Claims

```json
{
  "sub": "user-id",
  "role": "investigator",
  "sessionId": "session-id",
  "iss": "shadowtrace-api",
  "aud": "shadowtrace-web",
  "iat": 1760000000,
  "exp": 1760000900
}
```

Do not put sensitive personal data, API keys, or full permissions inside the token. Keep authorization decisions on the server.

### Server-Side Validation

Every protected request must:

1. Verify the signature using the expected algorithm.
2. Explicitly allow only the expected algorithm; never accept `none`.
3. Validate `iss`, `aud`, and `exp`.
4. Confirm the session has not been revoked.
5. Check the user's current role and permissions in MongoDB.

OWASP recommends validating the signature and explicitly restricting accepted algorithms rather than trusting token headers [web:1].

### Role Model

| Role | Permissions |
|---|---|
| Viewer | View own reports only |
| Investigator | Create investigations, run scans, view own graph |
| Analyst | View assigned investigations, add notes, export reports |
| Admin | Manage users, sources, and audit logs |

Use Angular route guards for navigation, but enforce every permission again in the Node API. Frontend guards are user experience; backend checks are security.

---

## 8. OSINT Integration Layer

### SpiderFoot

Use SpiderFoot as the primary discovery engine. Start a scan through its REST API, store the external scan ID, and poll for completion. Normalize results into entities and edges.

Best for:

- Domain and subdomain discovery
- Email and username mentions
- IP and host relationships
- Public profile discovery

### IntelOwl

Use IntelOwl for enrichment. Send a domain, IP, or indicator and attach reputation and threat intelligence to the relevant node.

Best for:

- Domain reputation
- IP intelligence
- Confidence scoring
- Threat context in reports

IntelOwl exposes a REST API designed for querying multiple intelligence sources through a single interface [web:44].

### Maigret Wrapper

Maigret is Python and CLI-based, so run it behind a small FastAPI service:

```text
POST /lookup-username
{ "username": "shadow_user" }

Response:
{
  "username": "shadow_user",
  "profiles": [
    { "site": "GitHub", "url": "https://github.com/shadow_user", "status": "found" }
  ]
}
```

The Node backend calls this wrapper, normalizes the profiles, and writes them to MongoDB.

### Caching and Rate Limiting

- Cache provider responses for 24–72 hours.
- Use a per-user and per-provider rate limit.
- Queue scans instead of running them synchronously.
- Add retries with exponential backoff for transient provider errors.
- Store raw provider responses for debugging and audit.

---

## 9. Graph Visualization Design

### Node Types

- **Seed identity** — the starting email, username, or domain.
- **Email** — an address connected to the identity.
- **Username** — a handle used across platforms.
- **Domain** — a website or owned property.
- **Profile** — a public account on a platform.
- **Breach** — a breach event associated with an email.
- **IP address** — infrastructure connected to a domain.

### Visual Encoding

- Node color represents entity type.
- Node size represents confidence or importance.
- Edge style represents relationship strength.
- Dashed edges represent inferred or low-confidence links.
- A warning badge marks breach-related nodes.

### Interaction Model

1. The seed node appears at the center.
2. First-degree neighbors are loaded automatically.
3. Clicking a node opens a side panel with evidence and source links.
4. Expanding a node loads its neighbors one hop at a time.
5. Filters let the user hide low-confidence or non-public findings.

Libraries such as `ngx-graph` are built for node-edge data rather than ordinary charts, which makes them a better fit than a standard charting library [web:11].

---

## 10. Security Architecture

### Application Security

- Hash passwords with bcrypt or Argon2.
- Enforce HTTPS everywhere.
- Validate and sanitize all investigation inputs.
- Use parameterized queries and Mongoose schema validation.
- Apply rate limits to authentication and scan endpoints.
- Set strict CORS origins.
- Add Helmet security headers.
- Log authentication failures and privilege changes.

### Data Protection

- Encrypt sensitive fields at rest where appropriate.
- Do not store raw passwords or private credentials.
- Redact secrets from logs.
- Give users a delete-my-investigation flow.
- Retain raw provider data only as long as needed.

### Abuse Prevention

- Require the user to confirm they own or are authorized to investigate the target.
- Limit scans per day.
- Block private addresses and internal network ranges.
- Do not allow scanning of government, financial, or healthcare domains without explicit approval.
- Add a synthetic-data mode for classroom demonstrations.

### Audit Logging

Record:

- Login success and failure
- Token refresh and revocation
- Investigation creation and deletion
- Scan starts and completions
- Role changes
- Report exports

Audit logs should be append-only from the application's perspective.

---

## 11. Ethical and Legal Boundaries

ShadowTrace is an educational exposure simulator, not a people-search engine.

- Use synthetic identities for the main demo.
- Use only authorized public APIs and public information.
- Do not collect private credentials, private messages, or non-public data.
- Do not bypass authentication, paywalls, or platform restrictions.
- Do not present probabilistic matches as facts.
- Show confidence levels and source attribution for every finding.
- Include a clear consent checkbox before running a scan.
- Provide a takedown or deletion path for investigation data.

Ethical OSINT practice requires verifying findings across independent sources, respecting privacy laws, and avoiding conclusions based on a single weak signal [web:13].

---

## 12. Deployment

### Local Development

```text
docker-compose.yml
├── angular-web
├── node-api
├── mongodb
├── spiderfoot
├── intelowl
└── maigret-wrapper
```

### Environment Variables

```env
NODE_ENV=development
PORT=3000
MONGODB_URI=mongodb://mongo:27017/shadowtrace
JWT_ACCESS_SECRET=replace-me
JWT_REFRESH_SECRET=replace-me
JWT_ACCESS_TTL=15m
JWT_REFRESH_TTL=7d
SPIDERFOOT_BASE_URL=http://spiderfoot:5001
SPIDERFOOT_API_KEY=replace-me
INTELOWL_BASE_URL=http://intelowl:8000
INTELOWL_API_KEY=replace-me
MAIGRET_BASE_URL=http://maigret:8001
HIBP_API_KEY=replace-me
```

### Production Notes

- Run the Node API behind a reverse proxy with TLS.
- Use a managed MongoDB instance with backups.
- Put OSINT workers on a separate network.
- Use a job queue such as BullMQ or RabbitMQ for scans.
- Add health checks for every service.
- Use structured JSON logging and error tracking.
- Keep provider API keys in a secrets manager, never in Angular.

---

## 13. Demo Flow

A strong five-minute demonstration:

1. Log in as an investigator and show the JWT-protected dashboard.
2. Create an investigation for a synthetic email.
3. Start a scan and show the live status indicator.
4. Open the graph and click the seed node.
5. Expand a username node and reveal connected public profiles.
6. Open a breach node and show the evidence panel.
7. Switch to the timeline and show what changed since the last scan.
8. Show the exposure score breakdown and one recommendation.
9. Log in as an admin and show the audit log entry for the scan.

The key moment is step 5: the teacher clicks a node and sees a new part of the identity graph appear with evidence attached.

---

## 14. Glossary

| Term | Meaning |
|---|---|
| OSINT | Open-source intelligence; information collected from publicly available sources |
| Entity | A distinct object in the graph, such as an email, username, or domain |
| Edge | A relationship between two entities |
| Node | The visual representation of an entity in the graph |
| Seed identity | The starting input for an investigation |
| Exposure score | A weighted estimate of how exposed an identity is |
| Confidence | How strongly the evidence supports a finding or relationship |
| Provenance | The source and history of a piece of evidence |
| Entity resolution | The process of deciding when two records refer to the same identity |
| JWT | JSON Web Token; a signed token used for authentication and authorization |
| Access token | A short-lived token sent with API requests |
| Refresh token | A longer-lived token used to obtain new access tokens |
| Token rotation | Issuing a new refresh token and invalidating the old one |
| RBAC | Role-based access control |
| Rate limiting | Restricting how many requests a user or client can make |
| Idempotency | Ensuring repeated requests do not create duplicate results |
| Graph traversal | Walking through nodes and edges to discover connections |
| Breach exposure | An email or account appearing in a known data breach |
| Synthetic identity | A fictional identity created for safe testing and demonstrations |

---

## 15. References

- [OWASP JSON Web Token Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/JSON_Web_Token_Cheat_Sheet.html)
- [SpiderFoot](https://github.com/smicallef/spiderfoot)
- [IntelOwl](https://github.com/intelowlproject/IntelOwl)
- [Maigret](https://github.com/soxoj/maigret)
- [ngx-graph](https://github.com/swimlane/ngx-graph)
- [API-s-for-OSINT](https://github.com/cipher387/API-s-for-OSINT)
