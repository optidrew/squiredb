# SquireDB

A terminal-based AI database assistant that lets you query and explore databases using natural language. Connect to any supported database, and SquireDB introspects the schema, understands your data model, and translates conversational questions into optimized queries — all from a reactive terminal UI.

## Why SquireDB?

Writing SQL (or MongoDB aggregations, or DynamoDB queries) requires knowing the exact syntax, table names, column types, and join relationships. SquireDB removes that friction: describe what you want in plain English, and it generates and executes the correct query against your database.

It's not just a query translator. SquireDB maintains conversation context across turns, remembers your preferences between sessions, and understands your schema deeply enough to suggest the right approach for your database type — whether that's a PostgreSQL join, a MongoDB aggregation pipeline, or a DynamoDB Query vs Scan decision.

## Supported Databases

| Database       | Driver            | Schema Discovery                              |
| -------------- | ----------------- | --------------------------------------------- |
| **PostgreSQL** | Bun.sql (native)  | `information_schema` introspection            |
| **MySQL**      | mysql2            | `information_schema` introspection            |
| **SQLite**     | bun:sqlite        | `PRAGMA` introspection                        |
| **MongoDB**    | mongodb (native)  | Statistical document sampling + type inference|
| **DynamoDB**   | AWS SDK v3        | Table description, GSI metadata, key schema   |

## Key Features

**Natural Language Queries** — Ask questions like *"what are the top 10 customers by total order value?"* and SquireDB generates the appropriate query for your database, executes it, and formats the results.

**Automatic Schema Introspection** — On connection, SquireDB discovers your tables, columns, types, primary keys, nullable fields, and (for DynamoDB) global secondary indexes. This schema context is provided to the AI so it generates accurate queries without hallucinating column names.

**Multi-Turn Conversations** — SquireDB maintains a 30-message context window. Follow-up questions like *"now break that down by month"* or *"exclude inactive users"* work naturally because the AI remembers prior queries and results.

**Persistent Memory** — Every 20 messages, SquireDB extracts key insights (your preferences, corrections, patterns) and stores them. In future sessions against the same database, those memories are loaded into context so the AI learns how you work.

**Query Safety** — Read-only mode is enforced by default. SQL queries are validated against destructive patterns (INSERT, UPDATE, DELETE, DROP). MongoDB and DynamoDB operations are whitelisted. DynamoDB scans are capped at 50,000 items to prevent runaway reads.

**Encrypted Credential Storage** — Database passwords, connection strings, and AWS secrets are encrypted at rest using the Web Crypto API before being stored in the local SQLite database. Saved connections can be reused across sessions without re-entering credentials.

**Cross-Database Tool System** — The AI agent uses OpenAI function calling with 10 specialized tools: query execution, table listing, schema description, query plan explanation, chat history search, memory recall, and more — each adapted to the connected database type.

**Full-Text Search** — Chat history and memories are indexed with SQLite FTS5, enabling fast relevance-ranked search across past conversations using BM25 scoring.

## Architecture

```
Terminal UI (React + Ink)
       |
  App State Machine
  (welcome → connect → introspect → chat)
       |
  AI Agent (OpenAI function calling)
       |
  Tool Dispatch ──→ Query Safety Validation
       |                    |
  Database Connector ←──────┘
  (PostgreSQL | MySQL | SQLite | MongoDB | DynamoDB)
       |
  Local Store (~/.squiredb/data.db)
  (sessions, messages, memories, encrypted connections)
```

The application is built as a **reactive terminal UI** using React and [Ink](https://github.com/vadimdemedes/ink), which renders React components to the terminal. The app progresses through a state machine: welcome screen with saved connections, connection form, schema display, and finally the chat interface.

The **AI agent** implements an agentic loop — it sends the user's message to OpenAI along with the full schema and available tools, then iteratively processes tool calls (executing queries, describing tables, etc.) until it has enough information to respond. Each tool call passes through the **query safety layer** before reaching the **database connector**, which provides a unified interface across all five database types.

All conversations, tool results, and extracted memories are persisted to a local **SQLite store** at `~/.squiredb/data.db` with full-text search indexing.

## Getting Started

### Prerequisites

- [Bun](https://bun.sh) runtime
- An [OpenAI API key](https://platform.openai.com/api-keys) set as `OPENAI_API_KEY`

### Install & Run

```bash
bun install
bun run src/index.tsx
```

### Build a Standalone Binary

```bash
bun build ./src/index.tsx --compile --minify --outfile squiredb
./squiredb
```

### Cross-Compilation

```bash
bun build ./src/index.tsx --compile --target=bun-linux-x64 --outfile squiredb-linux
bun build ./src/index.tsx --compile --target=bun-windows-x64 --outfile squiredb.exe
bun build ./src/index.tsx --compile --target=bun-darwin-x64 --outfile squiredb-mac-x64
bun build ./src/index.tsx --compile --target=bun-darwin-arm64 --outfile squiredb-mac-arm64
```

### Configuration

| Environment Variable | Description                          | Default        |
| -------------------- | ------------------------------------ | -------------- |
| `OPENAI_API_KEY`     | OpenAI API key (required)            | —              |
| `SQUIREDB_MODEL`     | OpenAI model to use                  | `gpt-5-mini`   |

## Tech Stack

- **Runtime**: [Bun](https://bun.sh) — JavaScript runtime, bundler, and package manager
- **Language**: TypeScript
- **Terminal UI**: React 19 + [Ink](https://github.com/vadimdemedes/ink) (React renderer for CLIs)
- **AI**: OpenAI API with function calling
- **Local Storage**: bun:sqlite with FTS5 full-text search
- **Database Drivers**: Bun.sql (Postgres), bun:sqlite, mysql2, mongodb, AWS SDK v3 (DynamoDB)
- **Distribution**: Compiles to a single standalone binary via `bun build --compile`
