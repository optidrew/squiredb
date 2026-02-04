import type { DbConnection } from "../db/connector.ts";

export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  default_value: string | null;
  is_primary_key: boolean;
}

export interface TableInfo {
  name: string;
  schema?: string;
  columns: ColumnInfo[];
  row_count?: number;
}

export interface SchemaInfo {
  tables: TableInfo[];
  dbType: string;
  dbName: string;
}

export async function introspectSchema(conn: DbConnection, dbName: string): Promise<SchemaInfo> {
  switch (conn.type) {
    case "postgres":
      return introspectPostgres(conn, dbName);
    case "mysql":
      return introspectMySQL(conn, dbName);
    case "sqlite":
      return introspectSQLite(conn, dbName);
  }
}

async function introspectPostgres(conn: DbConnection, dbName: string): Promise<SchemaInfo> {
  const tables: TableInfo[] = [];

  const tableRows = await conn.query(`
    SELECT table_schema, table_name
    FROM information_schema.tables
    WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
      AND table_type = 'BASE TABLE'
    ORDER BY table_schema, table_name
  `);

  for (const t of tableRows) {
    const schema = t.table_schema as string;
    const tableName = t.table_name as string;

    const cols = await conn.query(`
      SELECT
        c.column_name,
        c.data_type,
        c.is_nullable,
        c.column_default,
        CASE WHEN pk.column_name IS NOT NULL THEN true ELSE false END as is_pk
      FROM information_schema.columns c
      LEFT JOIN (
        SELECT ku.column_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage ku
          ON tc.constraint_name = ku.constraint_name
        WHERE tc.constraint_type = 'PRIMARY KEY'
          AND tc.table_schema = $1
          AND tc.table_name = $2
      ) pk ON pk.column_name = c.column_name
      WHERE c.table_schema = $1 AND c.table_name = $2
      ORDER BY c.ordinal_position
    `, [schema, tableName]);

    tables.push({
      name: tableName,
      schema,
      columns: cols.map((c) => ({
        name: c.column_name as string,
        type: c.data_type as string,
        nullable: c.is_nullable === "YES",
        default_value: c.column_default as string | null,
        is_primary_key: Boolean(c.is_pk),
      })),
    });
  }

  return { tables, dbType: "PostgreSQL", dbName };
}

async function introspectMySQL(conn: DbConnection, dbName: string): Promise<SchemaInfo> {
  const tables: TableInfo[] = [];

  const tableRows = await conn.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = ? AND table_type = 'BASE TABLE' ORDER BY table_name`,
    [dbName],
  );

  for (const t of tableRows) {
    const tableName = (t.TABLE_NAME ?? t.table_name) as string;

    const cols = await conn.query(
      `SELECT column_name, data_type, is_nullable, column_default, column_key
       FROM information_schema.columns
       WHERE table_schema = ? AND table_name = ?
       ORDER BY ordinal_position`,
      [dbName, tableName],
    );

    tables.push({
      name: tableName,
      columns: cols.map((c) => ({
        name: (c.COLUMN_NAME ?? c.column_name) as string,
        type: (c.DATA_TYPE ?? c.data_type) as string,
        nullable: (c.IS_NULLABLE ?? c.is_nullable) === "YES",
        default_value: (c.COLUMN_DEFAULT ?? c.column_default) as string | null,
        is_primary_key: (c.COLUMN_KEY ?? c.column_key) === "PRI",
      })),
    });
  }

  return { tables, dbType: "MySQL", dbName };
}

async function introspectSQLite(conn: DbConnection, dbName: string): Promise<SchemaInfo> {
  const tables: TableInfo[] = [];

  const tableRows = await conn.query(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  );

  for (const t of tableRows) {
    const tableName = t.name as string;
    const cols = await conn.query(`PRAGMA table_info('${tableName}')`);

    tables.push({
      name: tableName,
      columns: cols.map((c) => ({
        name: c.name as string,
        type: c.type as string,
        nullable: (c.notnull as number) === 0,
        default_value: c.dflt_value as string | null,
        is_primary_key: (c.pk as number) === 1,
      })),
    });
  }

  return { tables, dbType: "SQLite", dbName };
}

export function schemaToPromptString(schema: SchemaInfo): string {
  const lines: string[] = [`Database: ${schema.dbName} (${schema.dbType})`, ""];
  for (const table of schema.tables) {
    const prefix = table.schema && table.schema !== "public" ? `${table.schema}.` : "";
    lines.push(`Table: ${prefix}${table.name}`);
    for (const col of table.columns) {
      const pk = col.is_primary_key ? " [PK]" : "";
      const nullable = col.nullable ? "" : " NOT NULL";
      const def = col.default_value ? ` DEFAULT ${col.default_value}` : "";
      lines.push(`  - ${col.name}: ${col.type}${pk}${nullable}${def}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
