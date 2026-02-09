import { Database } from "bun:sqlite";
import { SQL } from "bun";
import mysql from "mysql2/promise";
import { MongoClient, type Db } from "mongodb";
import {
  DynamoDBClient,
  DescribeTableCommand,
  ListTablesCommand,
} from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  BatchGetCommand,
  BatchWriteCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";

export interface DbConnection {
  type: "postgres" | "mysql" | "sqlite" | "mongodb" | "dynamodb";
  query(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
  close(): Promise<void>;
}

export interface ConnectionConfig {
  type: "postgres" | "mysql" | "sqlite" | "mongodb" | "dynamodb";
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  password?: string;
  sqlitePath?: string;
  connectionString?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  endpoint?: string;
}

export async function createConnection(config: ConnectionConfig): Promise<DbConnection> {
  switch (config.type) {
    case "postgres":
      return connectPostgres(config);
    case "mysql":
      return connectMySQL(config);
    case "sqlite":
      return connectSQLite(config);
    case "mongodb":
      return connectMongoDB(config);
    case "dynamodb":
      return connectDynamoDB(config);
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

async function connectMongoDB(config: ConnectionConfig): Promise<DbConnection> {
  const uri = config.connectionString ??
    `mongodb://${config.username ? `${config.username}:${config.password ?? ""}@` : ""}${config.host ?? "localhost"}:${config.port ?? 27017}/${config.database ?? "test"}`;

  const client = new MongoClient(uri);
  await client.connect();

  const parsedDbName = new URL(
    uri.replace("mongodb://", "http://").replace("mongodb+srv://", "https://"),
  ).pathname.slice(1);
  const dbName = config.database ?? (parsedDbName || "test");
  const db = client.db(dbName);

  // Test connection
  await db.command({ ping: 1 });

  return {
    type: "mongodb",
    async query(jsonStr: string) {
      const cmd = JSON.parse(jsonStr) as {
        collection?: string;
        operation: string;
        filter?: Record<string, unknown>;
        projection?: Record<string, unknown>;
        sort?: Record<string, unknown>;
        limit?: number;
        skip?: number;
        pipeline?: Record<string, unknown>[];
        update?: Record<string, unknown>;
        document?: Record<string, unknown>;
        documents?: Record<string, unknown>[];
        options?: Record<string, unknown>;
        field?: string;
      };

      switch (cmd.operation) {
        case "listCollections": {
          const collections = await db.listCollections({}, { nameOnly: true }).toArray();
          return collections.map((c) => ({ name: c.name })) as Record<string, unknown>[];
        }
        case "estimatedDocumentCount": {
          if (!cmd.collection) throw new Error("collection is required for estimatedDocumentCount");
          const count = await db.collection(cmd.collection).estimatedDocumentCount();
          return [{ count }];
        }
        case "find": {
          if (!cmd.collection) throw new Error("collection is required for find");
          const coll = db.collection(cmd.collection);
          let cursor = coll.find(cmd.filter ?? {}, { projection: cmd.projection });
          if (cmd.sort) cursor = cursor.sort(cmd.sort);
          if (cmd.skip) cursor = cursor.skip(cmd.skip);
          if (cmd.limit) cursor = cursor.limit(cmd.limit);
          else cursor = cursor.limit(100);
          const docs = await cursor.toArray();
          return docs as Record<string, unknown>[];
        }
        case "aggregate": {
          if (!cmd.collection) throw new Error("collection is required for aggregate");
          const coll = db.collection(cmd.collection);
          const docs = await coll.aggregate(cmd.pipeline ?? []).toArray();
          return docs as Record<string, unknown>[];
        }
        case "countDocuments": {
          if (!cmd.collection) throw new Error("collection is required for countDocuments");
          const coll = db.collection(cmd.collection);
          const count = await coll.countDocuments(cmd.filter ?? {});
          return [{ count }];
        }
        case "distinct": {
          if (!cmd.collection) throw new Error("collection is required for distinct");
          const coll = db.collection(cmd.collection);
          const values = await coll.distinct(cmd.field ?? "_id", cmd.filter ?? {});
          return [{ values }];
        }
        case "insertOne": {
          if (!cmd.collection) throw new Error("collection is required for insertOne");
          const coll = db.collection(cmd.collection);
          const result = await coll.insertOne(cmd.document ?? {});
          return [{ insertedId: result.insertedId }];
        }
        case "insertMany": {
          if (!cmd.collection) throw new Error("collection is required for insertMany");
          const coll = db.collection(cmd.collection);
          const result = await coll.insertMany(cmd.documents ?? []);
          return [{ insertedCount: result.insertedCount, insertedIds: result.insertedIds }];
        }
        case "updateOne": {
          if (!cmd.collection) throw new Error("collection is required for updateOne");
          const coll = db.collection(cmd.collection);
          const result = await coll.updateOne(cmd.filter ?? {}, cmd.update ?? {});
          return [{ matchedCount: result.matchedCount, modifiedCount: result.modifiedCount }];
        }
        case "updateMany": {
          if (!cmd.collection) throw new Error("collection is required for updateMany");
          const coll = db.collection(cmd.collection);
          const result = await coll.updateMany(cmd.filter ?? {}, cmd.update ?? {});
          return [{ matchedCount: result.matchedCount, modifiedCount: result.modifiedCount }];
        }
        case "deleteOne": {
          if (!cmd.collection) throw new Error("collection is required for deleteOne");
          const coll = db.collection(cmd.collection);
          const result = await coll.deleteOne(cmd.filter ?? {});
          return [{ deletedCount: result.deletedCount }];
        }
        case "deleteMany": {
          if (!cmd.collection) throw new Error("collection is required for deleteMany");
          const coll = db.collection(cmd.collection);
          const result = await coll.deleteMany(cmd.filter ?? {});
          return [{ deletedCount: result.deletedCount }];
        }
        default:
          throw new Error(`Unsupported MongoDB operation: ${cmd.operation}`);
      }
    },
    async close() {
      await client.close();
    },
  };
}

type DynamoCommand = {
  operation: string;
  table?: string;
  tableName?: string;
  indexName?: string;
  key?: Record<string, unknown>;
  keys?: Record<string, unknown>[];
  item?: Record<string, unknown>;
  items?: Record<string, unknown>[];
  requestItems?: Record<string, unknown>;
  keyConditionExpression?: string;
  filterExpression?: string;
  projectionExpression?: string;
  expressionAttributeNames?: Record<string, string>;
  expressionAttributeValues?: Record<string, unknown>;
  updateExpression?: string;
  conditionExpression?: string;
  limit?: number;
  exclusiveStartKey?: Record<string, unknown>;
  consistentRead?: boolean;
  scanIndexForward?: boolean;
  returnValues?: string;
  exclusiveStartTableName?: string;
};

async function connectDynamoDB(config: ConnectionConfig): Promise<DbConnection> {
  if (!config.region) throw new Error("region is required for DynamoDB connections");
  if (!config.accessKeyId || !config.secretAccessKey) {
    throw new Error("accessKeyId and secretAccessKey are required for DynamoDB connections");
  }

  const client = new DynamoDBClient({
    region: config.region,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      ...(config.sessionToken ? { sessionToken: config.sessionToken } : {}),
    },
    ...(config.endpoint ? { endpoint: config.endpoint } : {}),
  });
  const docClient = DynamoDBDocumentClient.from(client, {
    marshallOptions: {
      removeUndefinedValues: true,
      convertClassInstanceToMap: true,
    },
  });

  // Test connection
  await client.send(new ListTablesCommand({ Limit: 1 }));

  return {
    type: "dynamodb",
    async query(jsonStr: string) {
      let cmd: DynamoCommand;
      try {
        cmd = JSON.parse(jsonStr) as DynamoCommand;
      } catch (err: any) {
        throw new Error(`Invalid JSON: ${err.message}`);
      }

      const rawOp = typeof cmd.operation === "string" ? cmd.operation.trim() : "";
      const op = rawOp.toLowerCase();
      const tableName = cmd.table ?? cmd.tableName;

      const numberLimit = typeof cmd.limit === "number" && Number.isFinite(cmd.limit)
        ? cmd.limit
        : undefined;

      switch (op) {
        case "listtables": {
          const names: string[] = [];
          let start = cmd.exclusiveStartTableName;
          const max = numberLimit;
          const pageLimit = max ? Math.min(max, 100) : 100;
          while (true) {
            const result = await client.send(new ListTablesCommand({
              Limit: pageLimit,
              ...(start ? { ExclusiveStartTableName: start } : {}),
            }));
            if (result.TableNames) names.push(...result.TableNames);
            start = result.LastEvaluatedTableName;
            if (!start) break;
            if (max && names.length >= max) break;
          }
          const trimmed = max ? names.slice(0, max) : names;
          return trimmed.map((name) => ({ name })) as Record<string, unknown>[];
        }
        case "describetable": {
          if (!tableName) throw new Error("table is required for describeTable");
          const result = await client.send(new DescribeTableCommand({ TableName: tableName }));
          const table = result.Table;
          if (!table) return [];
          return [{
            tableName: table.TableName,
            itemCount: table.ItemCount,
            tableStatus: table.TableStatus,
            keySchema: table.KeySchema,
            attributeDefinitions: table.AttributeDefinitions,
            billingModeSummary: table.BillingModeSummary,
            globalSecondaryIndexes: table.GlobalSecondaryIndexes?.map((idx) => ({
              indexName: idx.IndexName,
              keySchema: idx.KeySchema,
              projection: idx.Projection,
            })),
          }] as Record<string, unknown>[];
        }
        case "query": {
          if (!tableName) throw new Error("table is required for query");
          const allItems: Record<string, unknown>[] = [];
          const maxItems = numberLimit ?? 1000; // Default max 1000 items
          const pageSize = Math.min(maxItems, 100); // Fetch in pages of 100
          let startKey = cmd.exclusiveStartKey;

          while (allItems.length < maxItems) {
            const input: any = {
              TableName: tableName,
              Limit: Math.min(pageSize, maxItems - allItems.length),
            };
            if (cmd.keyConditionExpression) input.KeyConditionExpression = cmd.keyConditionExpression;
            if (cmd.filterExpression) input.FilterExpression = cmd.filterExpression;
            if (cmd.projectionExpression) input.ProjectionExpression = cmd.projectionExpression;
            if (cmd.expressionAttributeNames) input.ExpressionAttributeNames = cmd.expressionAttributeNames;
            if (cmd.expressionAttributeValues) input.ExpressionAttributeValues = cmd.expressionAttributeValues;
            if (cmd.indexName) input.IndexName = cmd.indexName;
            if (startKey) input.ExclusiveStartKey = startKey;
            if (typeof cmd.consistentRead === "boolean") input.ConsistentRead = cmd.consistentRead;
            if (typeof cmd.scanIndexForward === "boolean") input.ScanIndexForward = cmd.scanIndexForward;

            const result = await docClient.send(new QueryCommand(input));
            const items = (result.Items ?? []) as Record<string, unknown>[];
            allItems.push(...items);

            if (!result.LastEvaluatedKey) break; // No more pages
            startKey = result.LastEvaluatedKey;
          }
          return allItems;
        }
        case "scan": {
          if (!tableName) throw new Error("table is required for scan");
          const allItems: Record<string, unknown>[] = [];
          const maxItems = numberLimit ?? 1000; // Default max 1000 items
          const pageSize = 100; // DynamoDB page size for scanning
          let startKey = cmd.exclusiveStartKey;
          let scannedCount = 0;

          while (allItems.length < maxItems) {
            const input: any = {
              TableName: tableName,
              // Don't set Limit for scan with filterExpression - let DynamoDB scan more items
              // Limit applies to items scanned, not items returned after filter
            };
            if (cmd.filterExpression) input.FilterExpression = cmd.filterExpression;
            if (cmd.projectionExpression) input.ProjectionExpression = cmd.projectionExpression;
            if (cmd.expressionAttributeNames) input.ExpressionAttributeNames = cmd.expressionAttributeNames;
            if (cmd.expressionAttributeValues) input.ExpressionAttributeValues = cmd.expressionAttributeValues;
            if (startKey) input.ExclusiveStartKey = startKey;
            if (typeof cmd.consistentRead === "boolean") input.ConsistentRead = cmd.consistentRead;

            const result = await docClient.send(new ScanCommand(input));
            const items = (result.Items ?? []) as Record<string, unknown>[];
            allItems.push(...items);
            scannedCount += result.ScannedCount ?? 0;

            if (!result.LastEvaluatedKey) break; // No more pages
            startKey = result.LastEvaluatedKey;

            // Safety cap on total items scanned (not returned) to prevent runaway scans
            if (scannedCount > 50000) {
              allItems.push({ __warning: `Scan stopped after scanning ${scannedCount} items. Use a more specific filter or Query with a GSI.` });
              break;
            }
          }

          // Trim to maxItems if we got more
          if (allItems.length > maxItems) {
            return allItems.slice(0, maxItems);
          }
          return allItems;
        }
        case "getitem": {
          if (!tableName) throw new Error("table is required for getItem");
          if (!cmd.key) throw new Error("key is required for getItem");
          const input: any = {
            TableName: tableName,
            Key: cmd.key,
          };
          if (cmd.projectionExpression) input.ProjectionExpression = cmd.projectionExpression;
          if (cmd.expressionAttributeNames) input.ExpressionAttributeNames = cmd.expressionAttributeNames;
          if (typeof cmd.consistentRead === "boolean") input.ConsistentRead = cmd.consistentRead;
          const result = await docClient.send(new GetCommand(input));
          return result.Item ? [result.Item as Record<string, unknown>] : [];
        }
        case "batchgetitem": {
          const requestItems = cmd.requestItems ?? (tableName && cmd.keys
            ? { [tableName]: { Keys: cmd.keys } }
            : undefined);
          if (!requestItems) {
            throw new Error("requestItems or table+keys is required for batchGetItem");
          }
          const result = await docClient.send(new BatchGetCommand({
            RequestItems: requestItems as any,
          }));
          const responses = result.Responses ?? {};
          const tables = Object.keys(responses);
          const rows: Record<string, unknown>[] = [];
          for (const t of tables) {
            const items = responses[t] ?? [];
            for (const item of items as Record<string, unknown>[]) {
              rows.push(tables.length > 1 ? { __table: t, ...item } : item);
            }
          }
          return rows;
        }
        case "putitem": {
          if (!tableName) throw new Error("table is required for putItem");
          if (!cmd.item) throw new Error("item is required for putItem");
          const input: any = {
            TableName: tableName,
            Item: cmd.item,
          };
          if (cmd.conditionExpression) input.ConditionExpression = cmd.conditionExpression;
          if (cmd.expressionAttributeNames) input.ExpressionAttributeNames = cmd.expressionAttributeNames;
          if (cmd.expressionAttributeValues) input.ExpressionAttributeValues = cmd.expressionAttributeValues;
          const result = await docClient.send(new PutCommand(input));
          return result.Attributes ? [result.Attributes as Record<string, unknown>] : [];
        }
        case "updateitem": {
          if (!tableName) throw new Error("table is required for updateItem");
          if (!cmd.key) throw new Error("key is required for updateItem");
          if (!cmd.updateExpression) throw new Error("updateExpression is required for updateItem");
          const input: any = {
            TableName: tableName,
            Key: cmd.key,
            UpdateExpression: cmd.updateExpression,
          };
          if (cmd.conditionExpression) input.ConditionExpression = cmd.conditionExpression;
          if (cmd.expressionAttributeNames) input.ExpressionAttributeNames = cmd.expressionAttributeNames;
          if (cmd.expressionAttributeValues) input.ExpressionAttributeValues = cmd.expressionAttributeValues;
          if (cmd.returnValues) input.ReturnValues = cmd.returnValues;
          const result = await docClient.send(new UpdateCommand(input));
          return result.Attributes ? [result.Attributes as Record<string, unknown>] : [];
        }
        case "deleteitem": {
          if (!tableName) throw new Error("table is required for deleteItem");
          if (!cmd.key) throw new Error("key is required for deleteItem");
          const input: any = {
            TableName: tableName,
            Key: cmd.key,
          };
          if (cmd.conditionExpression) input.ConditionExpression = cmd.conditionExpression;
          if (cmd.expressionAttributeNames) input.ExpressionAttributeNames = cmd.expressionAttributeNames;
          if (cmd.expressionAttributeValues) input.ExpressionAttributeValues = cmd.expressionAttributeValues;
          if (cmd.returnValues) input.ReturnValues = cmd.returnValues;
          const result = await docClient.send(new DeleteCommand(input));
          return result.Attributes ? [result.Attributes as Record<string, unknown>] : [];
        }
        case "batchwriteitem": {
          if (!cmd.requestItems) throw new Error("requestItems is required for batchWriteItem");
          const result = await docClient.send(new BatchWriteCommand({
            RequestItems: cmd.requestItems as any,
          }));
          return result.UnprocessedItems && Object.keys(result.UnprocessedItems).length > 0
            ? [{ unprocessedItems: result.UnprocessedItems as Record<string, unknown> }]
            : [];
        }
        default:
          throw new Error(`Unsupported DynamoDB operation: ${cmd.operation}`);
      }
    },
    async close() {
      client.destroy();
    },
  };
}
