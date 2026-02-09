import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DB_PATH } from "../config/settings.ts";
import { encrypt, decrypt } from "../config/encryption.ts";

let db: Database | null = null;

export function getLocalDb(): Database {
  if (db) return db;
  mkdirSync(dirname(DB_PATH), { recursive: true });
  db = new Database(DB_PATH, { create: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA foreign_keys = ON");
  migrate(db);
  return db;
}

function migrate(db: Database) {
  const existing = db.query("SELECT sql FROM sqlite_master WHERE type='table' AND name='connections'").get() as { sql: string } | null;

  if (!existing) {
    db.run(`
      CREATE TABLE IF NOT EXISTS connections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('postgres','mysql','sqlite','mongodb','dynamodb')),
        host TEXT,
        port INTEGER,
        database_name TEXT,
        username TEXT,
        encrypted_password TEXT,
        encrypted_connection_string TEXT,
        sqlite_path TEXT,
        region TEXT,
        access_key_id TEXT,
        encrypted_secret_access_key TEXT,
        encrypted_session_token TEXT,
        endpoint TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        last_connected_at TEXT
      )
    `);
  } else {
    const hasDynamo = existing.sql.includes("'dynamodb'");
    if (!hasDynamo) {
      const columns = db.query("PRAGMA table_info('connections')").all() as Array<{ name: string }>;
      const hasConnString = columns.some((col) => col.name === "encrypted_connection_string");
      const connStringSelect = hasConnString ? "encrypted_connection_string" : "NULL as encrypted_connection_string";

      db.run("PRAGMA foreign_keys = OFF");
      db.run("BEGIN");
      try {
        db.run("DROP TABLE IF EXISTS connections_new");
        db.run(`
          CREATE TABLE connections_new (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            type TEXT NOT NULL CHECK(type IN ('postgres','mysql','sqlite','mongodb','dynamodb')),
            host TEXT,
            port INTEGER,
            database_name TEXT,
            username TEXT,
            encrypted_password TEXT,
            encrypted_connection_string TEXT,
            sqlite_path TEXT,
            region TEXT,
            access_key_id TEXT,
            encrypted_secret_access_key TEXT,
            encrypted_session_token TEXT,
            endpoint TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            last_connected_at TEXT
          )
        `);
        db.run(`
          INSERT INTO connections_new (
            id, name, type, host, port, database_name, username, encrypted_password, encrypted_connection_string,
            sqlite_path, region, access_key_id, encrypted_secret_access_key, encrypted_session_token, endpoint,
            created_at, last_connected_at
          )
          SELECT
            id, name, type, host, port, database_name, username, encrypted_password, ${connStringSelect},
            sqlite_path, NULL as region, NULL as access_key_id, NULL as encrypted_secret_access_key, NULL as encrypted_session_token, NULL as endpoint,
            created_at, last_connected_at
          FROM connections
        `);
        db.run("DROP TABLE connections");
        db.run("ALTER TABLE connections_new RENAME TO connections");
        db.run("COMMIT");
      } catch (err) {
        db.run("ROLLBACK");
        throw err;
      } finally {
        db.run("PRAGMA foreign_keys = ON");
      }
    } else {
      const columns = db.query("PRAGMA table_info('connections')").all() as Array<{ name: string }>;
      const hasConnString = columns.some((col) => col.name === "encrypted_connection_string");
      if (!hasConnString) {
        db.run("ALTER TABLE connections ADD COLUMN encrypted_connection_string TEXT");
      }
      const hasRegion = columns.some((col) => col.name === "region");
      if (!hasRegion) {
        db.run("ALTER TABLE connections ADD COLUMN region TEXT");
      }
      const hasAccessKeyId = columns.some((col) => col.name === "access_key_id");
      if (!hasAccessKeyId) {
        db.run("ALTER TABLE connections ADD COLUMN access_key_id TEXT");
      }
      const hasSecretAccessKey = columns.some((col) => col.name === "encrypted_secret_access_key");
      if (!hasSecretAccessKey) {
        db.run("ALTER TABLE connections ADD COLUMN encrypted_secret_access_key TEXT");
      }
      const hasSessionToken = columns.some((col) => col.name === "encrypted_session_token");
      if (!hasSessionToken) {
        db.run("ALTER TABLE connections ADD COLUMN encrypted_session_token TEXT");
      }
      const hasEndpoint = columns.some((col) => col.name === "endpoint");
      if (!hasEndpoint) {
        db.run("ALTER TABLE connections ADD COLUMN endpoint TEXT");
      }
    }
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL REFERENCES connections(id),
      title TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id),
      role TEXT NOT NULL CHECK(role IN ('user','assistant','system','tool')),
      content TEXT NOT NULL,
      tool_call_id TEXT,
      tool_calls TEXT,
      token_count INTEGER DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'default',
      connection_id TEXT REFERENCES connections(id),
      content TEXT NOT NULL,
      source_session_id TEXT REFERENCES sessions(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  // FTS5 tables
  db.run(`
    CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
      content,
      content_rowid='rowid',
      tokenize='porter unicode61'
    )
  `);

  db.run(`
    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
      content,
      content_rowid='rowid',
      tokenize='porter unicode61'
    )
  `);

  // Triggers to keep FTS in sync
  db.run(`
    CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
      INSERT INTO messages_fts(rowid, content) VALUES (NEW.rowid, NEW.content);
    END
  `);

  db.run(`
    CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
      INSERT INTO memories_fts(rowid, content) VALUES (NEW.rowid, NEW.content);
    END
  `);
}

// --- Connections ---

export interface SavedConnection {
  id: string;
  name: string;
  type: "postgres" | "mysql" | "sqlite" | "mongodb" | "dynamodb";
  host?: string;
  port?: number;
  database_name?: string;
  username?: string;
  encrypted_password?: string;
  encrypted_connection_string?: string;
  sqlite_path?: string;
  region?: string;
  access_key_id?: string;
  encrypted_secret_access_key?: string;
  encrypted_session_token?: string;
  endpoint?: string;
  created_at: string;
  last_connected_at: string | null;
}

export async function saveConnection(conn: {
  id: string;
  name: string;
  type: "postgres" | "mysql" | "sqlite" | "mongodb" | "dynamodb";
  host?: string;
  port?: number;
  database_name?: string;
  username?: string;
  password?: string;
  connection_string?: string;
  sqlite_path?: string;
  region?: string;
  access_key_id?: string;
  secret_access_key?: string;
  session_token?: string;
  endpoint?: string;
}): Promise<void> {
  const db = getLocalDb();
  const encPassword = conn.password ? await encrypt(conn.password) : null;
  const encConnectionString = conn.connection_string ? await encrypt(conn.connection_string) : null;
  const encSecretAccessKey = conn.secret_access_key ? await encrypt(conn.secret_access_key) : null;
  const encSessionToken = conn.session_token ? await encrypt(conn.session_token) : null;
  db.run(
    `INSERT OR REPLACE INTO connections (
      id, name, type, host, port, database_name, username, encrypted_password, encrypted_connection_string, sqlite_path,
      region, access_key_id, encrypted_secret_access_key, encrypted_session_token, endpoint
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      conn.id,
      conn.name,
      conn.type,
      conn.host ?? null,
      conn.port ?? null,
      conn.database_name ?? null,
      conn.username ?? null,
      encPassword,
      encConnectionString,
      conn.sqlite_path ?? null,
      conn.region ?? null,
      conn.access_key_id ?? null,
      encSecretAccessKey,
      encSessionToken,
      conn.endpoint ?? null,
    ],
  );
}

export function listConnections(): SavedConnection[] {
  const db = getLocalDb();
  return db.query("SELECT * FROM connections ORDER BY last_connected_at DESC NULLS LAST, created_at DESC").all() as SavedConnection[];
}

export async function getConnectionSecrets(connId: string): Promise<{
  password: string | null;
  connectionString: string | null;
  secretAccessKey: string | null;
  sessionToken: string | null;
}> {
  const db = getLocalDb();
  const row = db.query(
    "SELECT encrypted_password, encrypted_connection_string, encrypted_secret_access_key, encrypted_session_token FROM connections WHERE id = ?",
  ).get(connId) as {
    encrypted_password: string | null;
    encrypted_connection_string: string | null;
    encrypted_secret_access_key: string | null;
    encrypted_session_token: string | null;
  } | null;
  const password = row?.encrypted_password ? await decrypt(row.encrypted_password) : null;
  const connectionString = row?.encrypted_connection_string ? await decrypt(row.encrypted_connection_string) : null;
  const secretAccessKey = row?.encrypted_secret_access_key ? await decrypt(row.encrypted_secret_access_key) : null;
  const sessionToken = row?.encrypted_session_token ? await decrypt(row.encrypted_session_token) : null;
  return { password, connectionString, secretAccessKey, sessionToken };
}

export async function getConnectionPassword(connId: string): Promise<string | null> {
  const secrets = await getConnectionSecrets(connId);
  return secrets.password;
}

export function touchConnection(connId: string): void {
  const db = getLocalDb();
  db.run("UPDATE connections SET last_connected_at = datetime('now') WHERE id = ?", [connId]);
}

export function deleteConnection(connId: string): void {
  const db = getLocalDb();
  db.run("DELETE FROM connections WHERE id = ?", [connId]);
}

// --- Sessions ---

export function createSession(id: string, connectionId: string, title?: string): void {
  const db = getLocalDb();
  db.run(
    "INSERT INTO sessions (id, connection_id, title) VALUES (?, ?, ?)",
    [id, connectionId, title ?? null],
  );
}

export function listSessions(connectionId: string): Array<{ id: string; title: string | null; created_at: string; updated_at: string }> {
  const db = getLocalDb();
  return db.query("SELECT id, title, created_at, updated_at FROM sessions WHERE connection_id = ? ORDER BY updated_at DESC").all(connectionId) as any[];
}

export function updateSessionTitle(sessionId: string, title: string): void {
  const db = getLocalDb();
  db.run("UPDATE sessions SET title = ?, updated_at = datetime('now') WHERE id = ?", [title, sessionId]);
}

// --- Messages ---

export interface StoredMessage {
  id: string;
  session_id: string;
  role: string;
  content: string;
  tool_call_id: string | null;
  tool_calls: string | null;
  token_count: number;
  created_at: string;
}

export function addMessage(msg: {
  id: string;
  session_id: string;
  role: string;
  content: string;
  tool_call_id?: string;
  tool_calls?: string;
  token_count?: number;
}): void {
  const db = getLocalDb();
  db.run(
    `INSERT INTO messages (id, session_id, role, content, tool_call_id, tool_calls, token_count)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [msg.id, msg.session_id, msg.role, msg.content, msg.tool_call_id ?? null, msg.tool_calls ?? null, msg.token_count ?? 0],
  );
  db.run("UPDATE sessions SET updated_at = datetime('now') WHERE id = ?", [msg.session_id]);
}

export function getSessionMessages(sessionId: string, limit = 100): StoredMessage[] {
  const db = getLocalDb();
  return db.query(
    "SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC LIMIT ?",
  ).all(sessionId, limit) as StoredMessage[];
}

export function getSessionMessageCount(sessionId: string): number {
  const db = getLocalDb();
  const row = db.query("SELECT COUNT(*) as cnt FROM messages WHERE session_id = ?").get(sessionId) as { cnt: number };
  return row.cnt;
}

export function searchHistory(query: string, sessionId?: string): StoredMessage[] {
  const db = getLocalDb();
  if (sessionId) {
    return db.query(`
      SELECT m.* FROM messages m
      JOIN messages_fts f ON m.rowid = f.rowid
      WHERE messages_fts MATCH ? AND m.session_id = ?
      ORDER BY bm25(messages_fts) LIMIT 20
    `).all(query, sessionId) as StoredMessage[];
  }
  return db.query(`
    SELECT m.* FROM messages m
    JOIN messages_fts f ON m.rowid = f.rowid
    WHERE messages_fts MATCH ?
    ORDER BY bm25(messages_fts) LIMIT 20
  `).all(query) as StoredMessage[];
}

// --- Memories ---

export interface StoredMemory {
  id: string;
  user_id: string;
  connection_id: string | null;
  content: string;
  source_session_id: string | null;
  created_at: string;
}

export function addMemory(mem: {
  id: string;
  user_id?: string;
  connection_id?: string;
  content: string;
  source_session_id?: string;
}): void {
  const db = getLocalDb();
  db.run(
    `INSERT INTO memories (id, user_id, connection_id, content, source_session_id)
     VALUES (?, ?, ?, ?, ?)`,
    [mem.id, mem.user_id ?? "default", mem.connection_id ?? null, mem.content, mem.source_session_id ?? null],
  );
}

export function searchMemories(query: string, userId = "default", connectionId?: string): StoredMemory[] {
  const db = getLocalDb();
  if (connectionId) {
    return db.query(`
      SELECT m.* FROM memories m
      JOIN memories_fts f ON m.rowid = f.rowid
      WHERE memories_fts MATCH ? AND m.user_id = ? AND (m.connection_id = ? OR m.connection_id IS NULL)
      ORDER BY bm25(memories_fts) LIMIT 10
    `).all(query, userId, connectionId) as StoredMemory[];
  }
  return db.query(`
    SELECT m.* FROM memories m
    JOIN memories_fts f ON m.rowid = f.rowid
    WHERE memories_fts MATCH ? AND m.user_id = ?
    ORDER BY bm25(memories_fts) LIMIT 10
  `).all(query, userId) as StoredMemory[];
}

export function getRecentMemories(userId = "default", limit = 10): StoredMemory[] {
  const db = getLocalDb();
  return db.query(
    "SELECT * FROM memories WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
  ).all(userId, limit) as StoredMemory[];
}
