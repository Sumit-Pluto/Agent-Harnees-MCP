# Roof CRM — MCP Agent Harness

An **agentic AI assistant** that answers natural-language questions about a
roofing-CRM database. A Groq-hosted LLM plans across multiple steps, calls
database tools exposed over the **Model Context Protocol (MCP)**, observes the
results, and keeps going until it has a real answer — then summarises it for
the user.

It is not a one-shot "prompt → SQL" call. It is a proper **agent harness**: a
`think → act → observe` loop, bounded by a safety step limit, with
self-correction on errors.

---

## Table of contents

- [Architecture](#architecture)
- [How it works (the agent loop)](#how-it-works-the-agent-loop)
- [Project layout](#project-layout)
- [The MCP tools](#the-mcp-tools)
- [Prerequisites](#prerequisites)
- [Setup](#setup)
- [Running it](#running-it)
- [Configuration](#configuration)
- [API](#api)
- [Troubleshooting](#troubleshooting)

---

## Architecture

The system has two independent processes plus a browser UI:

```
   ┌──────────────────────┐
   │   Frontend (browser) │   index.html — chat UI
   │   mcp-groq-client    │
   └──────────┬───────────┘
              │  POST /api/chat  { prompt, threadId }
              ▼
   ┌──────────────────────────────────────────────┐
   │  AGENT HARNESS  (mcp-groq-client)              │
   │                                                │
   │   server.js   Express + Redis (chat memory)    │
   │      │                                          │
   │      ▼                                          │
   │   agent.js    HarnessAgent  ── the LLM loop ──┐ │
   │      │  think (Groq LLM)                       │ │
   │      │  act   (choose MCP tool)                │ │
   │      │  observe (feed result back)             │ │
   │      └─ repeat until done / max steps ─────────┘ │
   └──────────┬─────────────────────────────────────┘
              │  MCP client  (stdio transport)
              ▼
   ┌──────────────────────────────────────────────┐
   │  MCP TOOL SERVER  (roof-crm-mcp-server)        │
   │   server.js   exposes 3 tools over MCP         │
   │   tools/*.js  search_leads / analyze_leads /   │
   │               get_table_schema                 │
   │   db.js       pg connection pool               │
   └──────────┬─────────────────────────────────────┘
              │  SQL (SELECT only)
              ▼
        ┌───────────────┐
        │   Neon DB     │   Postgres — roof_damage_crm_demo
        └───────────────┘
```

**Separation of concerns:**

| Layer            | Role                         | Tech                          |
| ---------------- | ---------------------------- | ----------------------------- |
| **Brain**        | Plans & decides which tools to call | Groq (`llama-3.3-70b-versatile`) |
| **Harness**      | Runs the agent loop, traces, self-corrects | `agent.js` (`HarnessAgent`) |
| **Transport**    | HTTP API + conversation memory | Express + Redis             |
| **Hands (MCP)**  | Typed tools over a standard protocol | `@modelcontextprotocol/sdk` |
| **Data**         | The CRM table                | Neon Postgres                 |

---

## How it works (the agent loop)

The core is `HarnessAgent.run()` in
[`mcp-groq-client/agent.js`](mcp-groq-client/agent.js). On each request:

1. **Seed context** — `server.js` builds the message list: a system prompt
   (with the live table schema), recent history pulled from Redis, and the new
   user prompt.
2. **Think** — the harness asks the LLM what to do next, passing the available
   MCP tools.
3. **Decide:**
   - **No tool calls** → the agent considers the task done and returns the
     final answer.
   - **Tool calls** → it moves to *act*.
4. **Act** — every requested tool is executed via the MCP client.
5. **Observe** — results are appended back into the message history (truncated
   if huge). Tool errors are fed back too, so the model can **self-correct**
   (e.g. fix a wrong column name and retry).
6. **Loop** — back to step 2, until the model stops asking for tools **or** the
   `maxSteps` safety ceiling is hit. If the ceiling is hit, one final tool-less
   call forces the model to commit to an answer instead of looping forever.

Every step emits a trace line (`[trace] ...`) for observability.

The response sent to the frontend is:

```json
{ "reply": "…summary…", "threadId": "…", "rawData": [ { "tool": "...", "data": ... } ] }
```

`rawData` lets the UI render the raw query results while the `reply` stays a
concise summary.

---

## Project layout

```
MCP/
├── README.md
├── .gitignore
├── mcp-groq-client/            # the agent harness + HTTP API + UI
│   ├── agent.js                #   HarnessAgent — the think/act/observe loop
│   ├── server.js               #   Express server, Redis memory, MCP client
│   ├── index.html              #   browser chat UI
│   ├── package.json
│   └── .env.example
└── roof-crm-mcp-server/        # the MCP tool server
    ├── server.js               #   registers + dispatches MCP tools
    ├── db.js                   #   Postgres connection pool
    ├── tools/
    │   ├── search_leads.js     #   filtered lead search
    │   ├── analyze_leads.js    #   arbitrary SELECT analytics
    │   └── get_table_schema.js #   schema discovery
    ├── package.json
    └── .env.example
```

---

## The MCP tools

The MCP server exposes three tools (see
[`roof-crm-mcp-server/server.js`](roof-crm-mcp-server/server.js)):

| Tool                | Purpose                                                        | Args |
| ------------------- | -------------------------------------------------------------- | ---- |
| `get_table_schema`  | Discover exact column names / types before writing SQL         | `table_name?` |
| `search_leads`      | Filtered lookup on `roof_damage_crm_demo`                      | `city?`, `state?`, `damage_type?` |
| `analyze_leads`     | Run an analytical query (counts, ORDER BY, aggregates, …)     | `sql_query` (**SELECT only**) |

**Safety:** `analyze_leads` rejects anything that isn't a `SELECT`, so the
agent cannot mutate the database.

---

## Prerequisites

- **Node.js 18+** (developed on Node 24)
- **Redis** running locally (used for per-thread conversation memory)
- A **Neon Postgres** database with a `roof_damage_crm_demo` table
- A **Groq API key**

---

## Setup

```bash
# 1. Clone
git clone <your-repo-url>
cd MCP

# 2. Install the MCP tool server
cd roof-crm-mcp-server
npm install
cp .env.example .env          # then edit .env with your DATABASE_URL

# 3. Install the agent harness
cd ../mcp-groq-client
npm install
cp .env.example .env          # then edit .env with GROQ_API_KEY + DATABASE_URL
```

Fill both `.env` files with real values (see [Configuration](#configuration)).
The `.env` files are git-ignored — only the `.env.example` templates are
committed.

---

## Running it

You **do not** start the MCP server yourself — the harness spawns it
automatically over stdio.

```bash
# 1. Make sure Redis is up
redis-server          # or: brew services start redis

# 2. Start the agent harness (it launches the MCP server for you)
cd mcp-groq-client
node server.js
# → Connected to Redis
# → Connected to MCP server
# → Table schema loaded: ...
# → Backend running on http://localhost:3001

# 3. Open the UI
open index.html       # or just double-click it
```

Then ask things like:

> "Which city has the most hail-damage leads?"
> "How many leads are in Texas?"
> "Show me the 5 most recent leads in Phoenix, AZ."

---

## Configuration

### `mcp-groq-client/.env`

| Variable          | Required | Description |
| ----------------- | -------- | ----------- |
| `GROQ_API_KEY`    | yes      | Groq API key (https://console.groq.com/keys) |
| `DATABASE_URL`    | yes      | Neon Postgres connection string (used to preload schema) |
| `MCP_SERVER_PATH` | no       | Override path to the MCP server; defaults to `../roof-crm-mcp-server/server.js` |
| `REDIS_URL`       | no       | Defaults to `redis://localhost:6379` |

### `roof-crm-mcp-server/.env`

| Variable       | Required | Description |
| -------------- | -------- | ----------- |
| `DATABASE_URL` | yes      | Neon Postgres connection string the tools query |

### Tuning the agent

In [`mcp-groq-client/server.js`](mcp-groq-client/server.js):

- `MAX_AGENT_STEPS` — how many think/act/observe rounds before forcing a final
  answer (default `8`).

In [`mcp-groq-client/agent.js`](mcp-groq-client/agent.js) (`HarnessAgent`
options): `model`, `temperature`, `maxToolResultChars`, `onStep` (trace hook).

---

## API

### `POST /api/chat`

**Request**

```json
{ "prompt": "How many leads are in Texas?", "threadId": "optional-uuid" }
```

`threadId` is optional — omit it on the first message and reuse the returned
one to keep conversation context (history is stored in Redis for 1 hour, last
10 messages).

**Response**

```json
{
  "reply": "There are 42 leads in Texas.",
  "threadId": "…",
  "rawData": [ { "tool": "analyze_leads", "data": { "results": [...], "count": 42 } } ]
}
```

---

## Troubleshooting

| Symptom | Likely cause / fix |
| ------- | ------------------ |
| `Connected to Redis` never prints / connection refused | Redis isn't running — start `redis-server`. |
| Agent connects but every query errors | `DATABASE_URL` wrong or table missing — check the MCP server `.env`. |
| `Failed to fetch table schema` on startup | DB unreachable or `roof_damage_crm_demo` doesn't exist. |
| MCP server fails to spawn | Path wrong — set `MCP_SERVER_PATH`, or keep the two folders side by side. |
| Empty / generic answers | Groq key invalid or rate-limited — check `GROQ_API_KEY`. |

---

## Security notes

- `.env` files are git-ignored — **never commit real keys**. Only
  `.env.example` is tracked.
- `analyze_leads` enforces SELECT-only queries, blocking writes/deletes.
- The Postgres pool uses SSL (`rejectUnauthorized: false` for Neon's managed
  certs).
