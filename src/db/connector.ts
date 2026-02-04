import { Database } from "bun:sqlite";
import { SQL } from "bun";
import mysql from "mysql2/promise";

export interface DbConnection {
  type: "postgres" | "mysql" | "sqlite";
  query(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
  close(): Promise<void>;
}

export interface ConnectionConfig {
  type: "postgres" | "mysql" | "sqlite";
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  password?: string;
  sqlitePath?: string;
}

export async function createConnection(config: ConnectionConfig): Promise<DbConnection> {
  switch (config.type) {
    case "postgres":
      return connectPostgres(config);
    case "mysql":
      return connectMySQL(config);
    case "sqlite":
      return connectSQLite(config);
  }
}

async function connectPostgres(config: ConnectionConfig): Promise<DbConnection> {
  const sql = new SQL({
    hostname: config.host ?? "localhost",
    port: config.port ?? 5432,
    database: config.database ?? "postgres",
    username: config.username ?? "postgres",
    password: config.password ?? "",
  });

  // Test connection
  await sql`SELECT 1`;

  return {
    type: "postgres",
    async query(text: string, params?: unknown[]) {
      if (params?.length) {
        // Bun.sql uses tagged templates; for parameterized queries, use unsafe with params
        const result = await sql.unsafe(text, params as any[]);
        return [...result] as Record<string, unknown>[];
      }
      const result = await sql.unsafe(text);
      return [...result] as Record<string, unknown>[];
    },
    async close() {
      await sql.close();
    },
  };
}

async function connectMySQL(config: ConnectionConfig): Promise<DbConnection> {
  const conn = await mysql.createConnection({
    host: config.host ?? "localhost",
    port: config.port ?? 3306,
    database: config.database,
    user: config.username ?? "root",
    password: config.password ?? "",
  });

  // Test connection
  await conn.execute("SELECT 1");

  return {
    type: "mysql",
    async query(text: string, params?: unknown[]) {
      const [rows] = await conn.execute(text, params);
      return rows as Record<string, unknown>[];
    },
    async close() {
      await conn.end();
    },
  };
}

async function connectSQLite(config: ConnectionConfig): Promise<DbConnection> {
  if (!config.sqlitePath) throw new Error("sqlitePath is required for SQLite connections");
  const db = new Database(config.sqlitePath, { create: true });
  db.run("PRAGMA journal_mode = WAL");

  return {
    type: "sqlite",
    async query(text: string, params?: unknown[]) {
      const stmt = db.prepare(text);
      // Check if the statement returns data
      if (text.trim().toUpperCase().startsWith("SELECT") ||
          text.trim().toUpperCase().startsWith("PRAGMA") ||
          text.trim().toUpperCase().startsWith("EXPLAIN") ||
          text.trim().toUpperCase().startsWith("WITH")) {
        return (params ? stmt.all(...(params as any[])) : stmt.all()) as Record<string, unknown>[];
      }
      params ? stmt.run(...(params as any[])) : stmt.run();
      return [];
    },
    async close() {
      db.close();
    },
  };
}
