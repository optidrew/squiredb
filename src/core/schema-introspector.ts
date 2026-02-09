import type { DbConnection } from "../db/connector.ts";

export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  default_value: string | null;
  is_primary_key: boolean;
  key_type?: "partition" | "sort"; // DynamoDB-specific: HASH = partition, RANGE = sort
}

export interface DynamoGSI {
  indexName: string;
  partitionKey: string;
  sortKey?: string;
  projectionType?: string; // ALL, KEYS_ONLY, INCLUDE
}

export interface TableInfo {
  name: string;
  schema?: string;
  columns: ColumnInfo[];
  row_count?: number;
  gsis?: DynamoGSI[]; // DynamoDB Global Secondary Indexes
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
    case "mongodb":
      return introspectMongoDB(conn, dbName);
    case "dynamodb":
      return introspectDynamoDB(conn, dbName);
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

function inferMongoType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    const elementTypes = new Set<string>();
    for (const item of value) {
      elementTypes.add(inferMongoType(item));
    }
    const typeList = elementTypes.size > 0 ? [...elementTypes].sort().join(" | ") : "unknown";
    return `array<${typeList}>`;
  }
  if (value instanceof Date) return "date";
  if (value && typeof value === "object") {
    const bsonType = (value as { _bsontype?: string })._bsontype;
    if (bsonType) {
      const normalized = bsonType.toLowerCase();
      if (normalized === "objectid") return "objectId";
      if (normalized === "decimal128") return "decimal128";
      if (normalized === "long") return "long";
      if (normalized === "binary") return "binary";
      if (normalized === "uuid") return "uuid";
      return normalized;
    }
    return "object";
  }
  const t = typeof value;
  if (t === "bigint") return "bigint";
  return t;
}

function inferMongoColumns(docs: Record<string, unknown>[]): ColumnInfo[] {
  const stats = new Map<string, { types: Set<string>; presentCount: number; nullCount: number }>();
  const totalDocs = docs.length;

  for (const doc of docs) {
    if (!doc || typeof doc !== "object") continue;
    for (const [key, value] of Object.entries(doc)) {
      const entry = stats.get(key) ?? { types: new Set<string>(), presentCount: 0, nullCount: 0 };
      entry.presentCount += 1;
      if (value === null) entry.nullCount += 1;
      entry.types.add(inferMongoType(value));
      stats.set(key, entry);
    }
  }

  const columns = [...stats.entries()].map(([name, entry]) => {
    const type = [...entry.types].sort().join(" | ") || "unknown";
    const nullable = entry.presentCount < totalDocs || entry.nullCount > 0;
    const isPrimaryKey = name === "_id";
    return {
      name,
      type,
      nullable: isPrimaryKey ? false : nullable,
      default_value: null,
      is_primary_key: isPrimaryKey,
    } satisfies ColumnInfo;
  });

  columns.sort((a, b) => {
    if (a.name === "_id") return -1;
    if (b.name === "_id") return 1;
    return a.name.localeCompare(b.name);
  });

  return columns;
}

function mapDynamoAttributeType(attrType: string | undefined): string {
  switch (attrType) {
    case "S":
      return "string";
    case "N":
      return "number";
    case "B":
      return "binary";
    default:
      return attrType ? attrType.toLowerCase() : "unknown";
  }
}

function inferDynamoType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    const elementTypes = new Set<string>();
    for (const item of value) {
      elementTypes.add(inferDynamoType(item));
    }
    const typeList = elementTypes.size > 0 ? [...elementTypes].sort().join(" | ") : "unknown";
    return `array<${typeList}>`;
  }
  if (value instanceof Set) {
    const elementTypes = new Set<string>();
    for (const item of value.values()) {
      elementTypes.add(inferDynamoType(item));
    }
    const typeList = elementTypes.size > 0 ? [...elementTypes].sort().join(" | ") : "unknown";
    return `set<${typeList}>`;
  }
  if (value instanceof Uint8Array) return "binary";
  if (value instanceof Date) return "date";
  if (value && typeof value === "object") {
    return "map";
  }
  const t = typeof value;
  if (t === "bigint") return "bigint";
  return t;
}

function inferDynamoColumns(items: Record<string, unknown>[]): ColumnInfo[] {
  const stats = new Map<string, { types: Set<string>; presentCount: number; nullCount: number }>();
  const totalItems = items.length;

  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    for (const [key, value] of Object.entries(item)) {
      const entry = stats.get(key) ?? { types: new Set<string>(), presentCount: 0, nullCount: 0 };
      entry.presentCount += 1;
      if (value === null) entry.nullCount += 1;
      entry.types.add(inferDynamoType(value));
      stats.set(key, entry);
    }
  }

  return [...stats.entries()].map(([name, entry]) => {
    const type = [...entry.types].sort().join(" | ") || "unknown";
    const nullable = entry.presentCount < totalItems || entry.nullCount > 0;
    return {
      name,
      type,
      nullable,
      default_value: null,
      is_primary_key: false,
    } satisfies ColumnInfo;
  });
}

function mergeDynamoColumns(
  inferred: ColumnInfo[],
  keyTypes: Map<string, "partition" | "sort">,
  attributeTypes: Map<string, string>,
): ColumnInfo[] {
  const byName = new Map<string, ColumnInfo>();
  for (const col of inferred) {
    byName.set(col.name, { ...col });
  }

  for (const [name, type] of attributeTypes.entries()) {
    const existing = byName.get(name);
    const keyType = keyTypes.get(name);
    const isKey = keyType !== undefined;
    if (existing) {
      if (existing.type !== type) {
        const merged = existing.type.includes(type) || type.includes(existing.type)
          ? (existing.type.includes(type) ? existing.type : type)
          : `${existing.type} | ${type}`;
        existing.type = merged;
      }
      if (isKey) {
        existing.is_primary_key = true;
        existing.key_type = keyType;
        existing.nullable = false;
      }
    } else {
      byName.set(name, {
        name,
        type,
        nullable: !isKey,
        default_value: null,
        is_primary_key: isKey,
        key_type: keyType,
      });
    }
  }

  for (const [keyName, keyType] of keyTypes) {
    if (!byName.has(keyName)) {
      byName.set(keyName, {
        name: keyName,
        type: attributeTypes.get(keyName) ?? "unknown",
        nullable: false,
        default_value: null,
        is_primary_key: true,
        key_type: keyType,
      });
    }
  }

  const columns = [...byName.values()];
  // Sort: partition key first, then sort key, then others alphabetically
  columns.sort((a, b) => {
    if (a.key_type === "partition" && b.key_type !== "partition") return -1;
    if (b.key_type === "partition" && a.key_type !== "partition") return 1;
    if (a.key_type === "sort" && b.key_type !== "sort") return -1;
    if (b.key_type === "sort" && a.key_type !== "sort") return 1;
    return a.name.localeCompare(b.name);
  });
  return columns;
}

async function introspectMongoDB(conn: DbConnection, dbName: string): Promise<SchemaInfo> {
  const collections = await conn.query(JSON.stringify({ operation: "listCollections" }));
  const tables: TableInfo[] = [];

  for (const c of collections) {
    const name = c.name as string | undefined;
    if (!name) continue;

    let columns: ColumnInfo[] = [];
    let rowCount: number | undefined = undefined;

    try {
      const docs = await conn.query(JSON.stringify({
        collection: name,
        operation: "find",
        limit: 50,
      }));
      columns = inferMongoColumns(docs);
    } catch {
      columns = [];
    }

    try {
      const countRows = await conn.query(JSON.stringify({
        collection: name,
        operation: "estimatedDocumentCount",
      }));
      const count = countRows[0]?.count;
      if (typeof count === "number") rowCount = count;
    } catch {
      rowCount = undefined;
    }

    tables.push({
      name,
      columns,
      row_count: rowCount,
    });
  }

  return { tables, dbType: "MongoDB", dbName };
}

async function introspectDynamoDB(conn: DbConnection, dbName: string): Promise<SchemaInfo> {
  const tableRows = await conn.query(JSON.stringify({ operation: "listTables" }));
  const tables: TableInfo[] = [];

  for (const t of tableRows) {
    const name = t.name as string | undefined;
    if (!name) continue;

    // Map from attribute name to key type (partition or sort)
    let keyTypes = new Map<string, "partition" | "sort">();
    let attributeTypes = new Map<string, string>();
    let rowCount: number | undefined = undefined;
    let gsis: DynamoGSI[] = [];

    try {
      const describeRows = await conn.query(JSON.stringify({
        operation: "describeTable",
        table: name,
      }));
      const desc = describeRows[0] as {
        keySchema?: Array<{ AttributeName?: string; KeyType?: string }>;
        attributeDefinitions?: Array<{ AttributeName?: string; AttributeType?: string }>;
        itemCount?: number;
        globalSecondaryIndexes?: Array<{
          indexName?: string;
          keySchema?: Array<{ AttributeName?: string; KeyType?: string }>;
          projection?: { ProjectionType?: string };
        }>;
      } | undefined;

      // Extract primary key schema with types
      const keySchema = desc?.keySchema ?? [];
      for (const key of keySchema) {
        if (key?.AttributeName) {
          const keyType = key.KeyType === "HASH" ? "partition" : "sort";
          keyTypes.set(key.AttributeName, keyType);
        }
      }

      const attrDefs = desc?.attributeDefinitions ?? [];
      for (const attr of attrDefs) {
        if (attr?.AttributeName) {
          attributeTypes.set(attr.AttributeName, mapDynamoAttributeType(attr.AttributeType));
        }
      }

      if (typeof desc?.itemCount === "number") {
        rowCount = desc.itemCount;
      }

      // Extract GSI information
      const gsiList = desc?.globalSecondaryIndexes ?? [];
      for (const gsi of gsiList) {
        if (!gsi?.indexName) continue;
        const gsiInfo: DynamoGSI = {
          indexName: gsi.indexName,
          partitionKey: "",
          projectionType: gsi.projection?.ProjectionType,
        };
        for (const key of gsi.keySchema ?? []) {
          if (key?.AttributeName) {
            if (key.KeyType === "HASH") {
              gsiInfo.partitionKey = key.AttributeName;
            } else if (key.KeyType === "RANGE") {
              gsiInfo.sortKey = key.AttributeName;
            }
          }
        }
        if (gsiInfo.partitionKey) {
          gsis.push(gsiInfo);
        }
      }
    } catch {
      keyTypes = new Map();
      attributeTypes = new Map();
      gsis = [];
    }

    let inferred: ColumnInfo[] = [];
    try {
      const items = await conn.query(JSON.stringify({
        operation: "scan",
        table: name,
        limit: 25,
      }));
      inferred = inferDynamoColumns(items);
    } catch {
      inferred = [];
    }

    const columns = mergeDynamoColumns(inferred, keyTypes, attributeTypes);
    tables.push({
      name,
      columns,
      row_count: rowCount,
      gsis: gsis.length > 0 ? gsis : undefined,
    });
  }

  return { tables, dbType: "DynamoDB", dbName };
}

export function schemaToPromptString(schema: SchemaInfo): string {
  const lines: string[] = [`Database: ${schema.dbName} (${schema.dbType})`, ""];
  const isDynamo = schema.dbType === "DynamoDB";
  const isMongo = schema.dbType === "MongoDB";

  for (const table of schema.tables) {
    const prefix = table.schema && table.schema !== "public" ? `${table.schema}.` : "";
    const label = isMongo ? "Collection" : "Table";
    const countSuffix = table.row_count !== undefined
      ? ` (${table.row_count} ${isMongo ? "docs" : isDynamo ? "items" : "rows"})`
      : "";
    lines.push(`${label}: ${prefix}${table.name}${isMongo || isDynamo ? countSuffix : ""}`);

    for (const col of table.columns) {
      let keyLabel = "";
      if (isDynamo && col.key_type) {
        keyLabel = col.key_type === "partition" ? " [PARTITION KEY]" : " [SORT KEY]";
      } else if (col.is_primary_key) {
        keyLabel = " [PK]";
      }
      const nullable = col.nullable ? "" : " NOT NULL";
      const def = col.default_value ? ` DEFAULT ${col.default_value}` : "";
      lines.push(`  - ${col.name}: ${col.type}${keyLabel}${nullable}${def}`);
    }

    // Include GSI information for DynamoDB tables
    if (isDynamo && table.gsis && table.gsis.length > 0) {
      lines.push("  Global Secondary Indexes:");
      for (const gsi of table.gsis) {
        const sortKeyPart = gsi.sortKey ? `, sort=${gsi.sortKey}` : "";
        const projectionPart = gsi.projectionType ? ` [${gsi.projectionType}]` : "";
        lines.push(`    - ${gsi.indexName}: partition=${gsi.partitionKey}${sortKeyPart}${projectionPart}`);
      }
    }

    lines.push("");
  }
  return lines.join("\n");
}
