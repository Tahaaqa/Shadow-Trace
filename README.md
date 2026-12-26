<div align="center">

# 🕵️ ShadowTrace

**Passive OSINT investigation platform: map a digital footprint, score its exposure, and report on it.**

[![CI](https://github.com/Tahaaqa/Shadow-Trace/actions/workflows/ci.yml/badge.svg)](https://github.com/Tahaaqa/Shadow-Trace/actions/workflows/ci.yml)
![Angular](https://img.shields.io/badge/Angular-22-DD0031?logo=angular&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-20-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![MongoDB](https://img.shields.io/badge/MongoDB-7-47A248?logo=mongodb&logoColor=white)
![Python](https://img.shields.io/badge/FastAPI-Maigret-009688?logo=fastapi&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)

[Features](#-features) · [Architecture](#-architecture) · [Quick start](#-quick-start) · [API](#-api-reference) · [Risk score](#-risk-scoring) · [Testing](#-testing)

</div>

---

## ✨ Features

| | |
|---|---|
| 🔎 **Multi-source scans** | Investigate an **email**, **username** or **domain** with SpiderFoot (passive modules only), XposedOrNot (breach data) and Maigret (account discovery) |
| 🕸️ **Entity graph** | Interactive relationship graph of the entities found, built with Cytoscape.js |
| 🕒 **Timeline** | Chronological view of every scan event in an investigation |
| 📊 **Risk score** | Weighted 0–100 exposure score with bands and remediation advice |
| 📄 **Reports** | Investigation report with a print-ready export |
| 🛡️ **Admin console** | User role management, audit log and source status |
| 🔐 **Secure by default** | JWT access/refresh tokens, RBAC, rate limiting, Helmet, Zod validation, domain denylist |

## 🏗️ Architecture

```mermaid
flowchart LR
    U([👤 Investigator]) --> W[Angular 22 SPA<br/>:4200]
    W -->|REST + JWT| A[Node / Express API<br/>:3000]
    A --> DB[(MongoDB 7)]
    A -->|Digest auth| SF[SpiderFoot<br/>passive only]
    A -->|HTTPS| XO[XposedOrNot API]
    A -->|internal network| MG[Maigret wrapper<br/>FastAPI]
```

<details>
<summary><b>📁 Repository layout</b></summary>

```
.
├── backend/            Express + TypeScript API
│   ├── src/
│   │   ├── controllers/   Route handlers
│   │   ├── providers/     SpiderFoot, XposedOrNot, Maigret, synthetic
│   │   ├── services/      Scan orchestration, graph, scoring
│   │   ├── models/        Mongoose schemas
│   │   ├── middleware/    Auth, RBAC, rate limiting, errors
│   │   └── validators/    Zod request schemas
│   └── tests/          Jest + Supertest
├── frontend/           Angular 22 SPA (investigation, graph, timeline, report, admin)
├── maigret/            FastAPI wrapper around Maigret 0.6.6
├── docker-compose.yml
└── .env.example
```

</details>

## 🚀 Quick start

**Requirements:** Docker with Docker Compose v2.

```bash
# 1. Clone
git clone https://github.com/Tahaaqa/Shadow-Trace.git
cd Shadow-Trace

# 2. Configure (then edit .env: secrets must be set, see below)
cp .env.example .env

# 3. Start everything
docker compose up --build -d

# 4. Create the demo accounts
docker compose exec node-api npm run seed
```

Then open **http://localhost:4200**.

| Service | URL |
|---|---|
| Web app | http://localhost:4200 |
| API | http://localhost:3000/api/health |
| SpiderFoot UI | http://127.0.0.1:5001 (localhost only) |

**Seeded accounts** (passwords from `.env`):

| Email | Role |
|---|---|
| `admin@shadowtrace.test` | admin |
| `investigator@shadowtrace.test` | investigator |

> [!IMPORTANT]
> The API refuses to start unless `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` are each **at least 32 characters** and not `replace-me`. SpiderFoot will not start without `SPIDERFOOT_USER` and `SPIDERFOOT_PASSWORD`. Seed passwords need at least 12 characters.

<details>
<summary><b>⚙️ Configuration reference</b></summary>

All variables live in `.env` (see [`.env.example`](.env.example)).

| Variable | Default | Description |
|---|---|---|
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | — | Token signing secrets (required, ≥ 32 chars) |
| `JWT_ACCESS_TTL` / `JWT_REFRESH_TTL` | `15m` / `7d` | Token lifetimes |
| `CORS_ORIGIN` | `http://localhost:4200` | Allowed frontend origin |
| `SCAN_PROVIDERS` | `spiderfoot,xposedornot,maigret` | Enabled providers (`synthetic` is also available for offline demos) |
| `SCAN_DAILY_LIMIT` | `20` | Scans allowed per user per day |
| `SPIDERFOOT_USER` / `SPIDERFOOT_PASSWORD` | — | Digest-auth login for the SpiderFoot container |
| `SPIDERFOOT_USECASE` | `passive` | Only `passive` is accepted |
| `SPIDERFOOT_MAX_RUNTIME_MS` | `150000` | Soft limit; partial results are kept |
| `SPIDERFOOT_MAX_CONCURRENT` | `2` | Parallel SpiderFoot runs |
| `XPOSEDORNOT_HOURLY_CAP` / `_DAILY_CAP` | `20` / `80` | Stay under the free API limits |
| `MAIGRET_TIMEOUT_MS` | `60000` | Maigret lookup timeout |
| `AUTH_RATE_LIMIT_MAX` / `API_RATE_LIMIT_MAX` | `10` / `300` | Requests per 15-minute window |
| `BCRYPT_COST` | `12` | Password hashing cost |

</details>

<details>
<summary><b>🧑‍💻 Running without Docker</b></summary>

```bash
# Backend (needs a running MongoDB and MONGODB_URI in .env)
cd backend && npm install && npm run dev

# Frontend
cd frontend && npm install && npm start

# Maigret wrapper
cd maigret && pip install -r requirements.txt && uvicorn app.main:app --port 8001
```

Set `SCAN_PROVIDERS=synthetic` to try the app without any external tool.

</details>

## 📡 API reference

All routes are prefixed with `/api`. 🔒 = needs a JWT, with the role shown.

<details>
<summary><b>Auth</b></summary>

| Method | Route | |
|---|---|---|
| `POST` | `/auth/register` | Create an account |
| `POST` | `/auth/login` | Get an access token and a refresh cookie |
| `POST` | `/auth/refresh` | Rotate tokens |
| `POST` | `/auth/logout` | End the session |
| `GET` | `/auth/me` | 🔒 Current user |

</details>

<details>
<summary><b>Investigations</b> (🔒 investigator)</summary>

| Method | Route | |
|---|---|---|
| `POST` | `/investigations` | Create (`label`, `inputType`: `email` \| `username` \| `domain`, `inputValue`) |
| `GET` | `/investigations` | List your investigations |
| `GET` | `/investigations/:id` | Details |
| `DELETE` | `/investigations/:id` | Delete with all related data |
| `POST` | `/investigations/:id/scan` | Start a scan |
| `GET` | `/investigations/:id/timeline` | Scan events |
| `GET` | `/investigations/:id/graph` | Entity graph |
| `GET` | `/investigations/:id/entities/:entityId` | Entity details |
| `GET` | `/investigations/:id/report` | Risk report |
| `POST` | `/investigations/:id/report/export` | Export (`format: "print"`) |
| `GET` | `/scans/:id` | Scan status |

</details>

<details>
<summary><b>Admin</b> (🔒 admin)</summary>

| Method | Route | |
|---|---|---|
| `GET` | `/admin/users` | List users |
| `PATCH` | `/admin/users/:id/role` | Change a user's role |
| `GET` | `/admin/audit-logs` | Audit trail |
| `GET` | `/admin/sources` | Provider status |

</details>

## 📊 Risk scoring

Each investigation gets a **0–100** score from five weighted factors (model v1.0):

| Factor | Weight |
|---|:-:|
| Breach exposure | 35% |
| Linkability between entities | 25% |
| Data sensitivity | 20% |
| Visibility | 10% |
| Recency (90-day half-life) | 10% |

| 🟢 Low | 🟡 Moderate | 🟠 High | 🔴 Critical |
|:-:|:-:|:-:|:-:|
| 0–24 | 25–49 | 50–74 | 75–100 |

Weights and thresholds live in [`scoring.config.ts`](backend/src/services/scoring/scoring.config.ts).

## 🛡️ Ethics and safeguards

ShadowTrace is built for **authorized, passive** reconnaissance:

- SpiderFoot runs **passive modules only**; active modules are rejected at startup.
- Private, internal, IP-literal, government and military domains are **denylisted**.
- Maigret checks a fixed list of top sites and **excludes sensitive categories** (health, religion, dating and more). It never logs usernames or results.
- Daily scan quotas, per-provider rate caps and a full **audit log**.

> [!WARNING]
> Investigate only people and assets you are authorized to assess. You are responsible for complying with applicable law.

## 🧪 Testing

```bash
cd backend  && npm test                                        # Jest + Supertest (needs a *_test MongoDB)
cd frontend && npm test -- --watch=false --browsers=ChromeHeadless
docker build --target test -t shadowtrace-maigret-test maigret && docker run --rm shadowtrace-maigret-test
```

GitHub Actions runs all three suites on every push and pull request. Backend tests refuse to run against a database whose name does not end in `_test`.

## 🧰 Tech stack

**Frontend:** Angular 22, RxJS, Cytoscape.js · **Backend:** Node.js 20, Express, Mongoose, Zod, JWT · **Data:** MongoDB 7 · **OSINT:** SpiderFoot, XposedOrNot, Maigret (FastAPI wrapper) · **Ops:** Docker Compose, GitHub Actions, Dependabot
