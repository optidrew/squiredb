import type { DbConnection } from "../db/connector.ts";
import type { SchemaInfo } from "./schema-introspector.ts";
import { validateDynamoCommand, validateMongoCommand, validateQuery } from "./query-safety.ts";
import { searchHistory, searchMemories } from "../db/local-store.ts";

export interface ToolResult {
  success: boolean;
  data?: unknown;
  error?: string;
}

export interface ToolContext {
  conn: DbConnection;
  schema: SchemaInfo;
  sessionId: string;
  allowWrites: boolean;
}

export async function handleToolCall(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult> {
  switch (name) {
    case "execute_sql":
      return executeSql(args.sql as string, ctx);
    case "execute_mongo":
      return executeMongo(args, ctx);
    case "execute_dynamo":
      return executeDynamo(args, ctx);
    case "describe_table":
      return describeTable(args.table_name as string, ctx);
    case "describe_collection":
      return describeCollection(args.collection_name as string, ctx);
    case "list_tables":
      return listTables(ctx);
    case "list_collections":
      return listCollections(ctx);
    case "explain_query_plan":
      return explainQueryPlan(args.sql as string, ctx);
    case "search_chat_history":
      return searchChatHistory(args.query as string, args.session_id as string | undefined, ctx);
    case "recall_memory":
      return recallMemory(args.query as string);
    default:
      return { success: false, error: `Unknown tool: ${name}` };
  }
}

async function executeSql(sql: string, ctx: ToolContext): Promise<ToolResult> {
  if (ctx.conn.type === "mongodb" || ctx.conn.type === "dynamodb") {
    return { success: false, error: "SQL tools are not available for MongoDB or DynamoDB connections." };
  }
  const validation = validateQuery(sql, ctx.allowWrites);
  if (!validation.safe) {
    return { success: false, error: validation.reason };
  }

  try {
    const rows = await ctx.conn.query(sql);
    return {
      success: true,
      data: {
        rows,
        rowCount: rows.length,
        statementType: validation.statementType,
      },
    };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
}

async function executeMongo(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  if (ctx.conn.type !== "mongodb") {
    return { success: false, error: "MongoDB tools are only available for MongoDB connections." };
  }
  const validation = validateMongoCommand(args, ctx.allowWrites);
  if (!validation.safe) {
    return { success: false, error: validation.reason };
  }

  try {
    const rows = await ctx.conn.query(JSON.stringify(args));
    return {
      success: true,
      data: {
        rows,
        rowCount: rows.length,
        statementType: validation.statementType,
      },
    };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
}

async function executeDynamo(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  if (ctx.conn.type !== "dynamodb") {
    return { success: false, error: "DynamoDB tools are only available for DynamoDB connections." };
  }
  const validation = validateDynamoCommand(args, ctx.allowWrites);
  if (!validation.safe) {
    return { success: false, error: validation.reason };
  }

  try {
    const rows = await ctx.conn.query(JSON.stringify(args));
    return {
      success: true,
      data: {
        rows,
        rowCount: rows.length,
        statementType: validation.statementType,
      },
    };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
}

async function describeTable(tableName: string, ctx: ToolContext): Promise<ToolResult> {
  if (ctx.conn.type === "mongodb") {
    return { success: false, error: "Use describe_collection for MongoDB connections." };
  }
  const table = ctx.schema.tables.find(
    (t) => t.name.toLowerCase() === tableName.toLowerCase(),
  );
  if (!table) {
    return { success: false, error: `Table '${tableName}' not found` };
  }
  return { success: true, data: table };
}

async function describeCollection(collectionName: string, ctx: ToolContext): Promise<ToolResult> {
  if (ctx.conn.type !== "mongodb") {
    return { success: false, error: "MongoDB tools are only available for MongoDB connections." };
  }
  const collection = ctx.schema.tables.find(
    (t) => t.name.toLowerCase() === collectionName.toLowerCase(),
  );
  if (!collection) {
    return { success: false, error: `Collection '${collectionName}' not found` };
  }
  return { success: true, data: collection };
}

async function listTables(ctx: ToolContext): Promise<ToolResult> {
  if (ctx.conn.type === "mongodb") {
    return { success: false, error: "Use list_collections for MongoDB connections." };
  }
  const tables = ctx.schema.tables.map((t) => ({
    name: t.name,
    schema: t.schema,
    columnCount: t.columns.length,
  }));
  return { success: true, data: tables };
}

async function listCollections(ctx: ToolContext): Promise<ToolResult> {
  if (ctx.conn.type !== "mongodb") {
    return { success: false, error: "MongoDB tools are only available for MongoDB connections." };
  }
  const collections = ctx.schema.tables.map((t) => ({
    name: t.name,
    fieldCount: t.columns.length,
    documentCount: t.row_count,
  }));
  return { success: true, data: collections };
}

async function explainQueryPlan(sql: string, ctx: ToolContext): Promise<ToolResult> {
  if (ctx.conn.type === "mongodb" || ctx.conn.type === "dynamodb") {
    return { success: false, error: "SQL tools are not available for MongoDB or DynamoDB connections." };
  }
  const validation = validateQuery(sql, false);
  if (!validation.safe) {
    return { success: false, error: validation.reason };
  }

  try {
    const explainSql = ctx.conn.type === "mysql" ? `EXPLAIN ${sql}` : `EXPLAIN ANALYZE ${sql}`;
    const rows = await ctx.conn.query(explainSql);
    return { success: true, data: rows };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
}

async function searchChatHistory(
  query: string,
  sessionId: string | undefined,
  ctx: ToolContext,
): Promise<ToolResult> {
  try {
    const results = searchHistory(query, sessionId ?? ctx.sessionId);
    return {
      success: true,
      data: results.map((m) => ({
        role: m.role,
        content: m.content.substring(0, 500),
        created_at: m.created_at,
      })),
    };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
}

async function recallMemory(query: string): Promise<ToolResult> {
  try {
    const results = searchMemories(query);
    return {
      success: true,
      data: results.map((m) => ({
        content: m.content,
        created_at: m.created_at,
      })),
    };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
}

export const toolDefinitions = [
  {
    type: "function" as const,
    function: {
      name: "execute_sql",
      description: "Execute a SQL query against the connected database. Use this for all data retrieval and analysis. Only SELECT/read queries unless write mode is enabled.",
      parameters: {
        type: "object",
        properties: {
          sql: {
            type: "string",
            description: "The SQL query to execute",
          },
        },
        required: ["sql"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "describe_table",
      description: "Get detailed column information for a specific table including types, nullability, defaults, and primary keys.",
      parameters: {
        type: "object",
        properties: {
          table_name: {
            type: "string",
            description: "Name of the table to describe",
          },
        },
        required: ["table_name"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "list_tables",
      description: "List all tables in the database with their column counts.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "explain_query_plan",
      description: "Run EXPLAIN ANALYZE on a query to see the execution plan. Use this to help optimize slow queries.",
      parameters: {
        type: "object",
        properties: {
          sql: {
            type: "string",
            description: "The SELECT query to explain",
          },
        },
        required: ["sql"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "search_chat_history",
      description: "Search through previous chat messages using full-text search. Useful for recalling past conversations about specific topics.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search query",
          },
          session_id: {
            type: "string",
            description: "Optional: limit search to a specific session",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "recall_memory",
      description: "Search through stored memories about user preferences, database patterns, and past insights.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "What to search for in memories",
          },
        },
        required: ["query"],
      },
    },
  },
];

const mongoToolDefinitions = [
  {
    type: "function" as const,
    function: {
      name: "execute_mongo",
      description: "Execute a MongoDB command against the connected database. Use this for all data retrieval and analysis. Prefer read operations unless write mode is enabled.",
      parameters: {
        type: "object",
        properties: {
          collection: {
            type: "string",
            description: "The collection to query",
          },
          operation: {
            type: "string",
            description: "Operation name (find, aggregate, countDocuments, distinct, insertOne, insertMany, updateOne, updateMany, deleteOne, deleteMany)",
          },
          filter: { type: "object", description: "Filter document for find/update/delete/count" },
          projection: { type: "object", description: "Projection for find" },
          sort: { type: "object", description: "Sort for find" },
          limit: { type: "number", description: "Limit for find" },
          skip: { type: "number", description: "Skip for find" },
          pipeline: { type: "array", items: { type: "object" }, description: "Aggregation pipeline for aggregate" },
          update: { type: "object", description: "Update document for updateOne/updateMany" },
          document: { type: "object", description: "Document for insertOne" },
          documents: { type: "array", items: { type: "object" }, description: "Documents for insertMany" },
          options: { type: "object", description: "Options for the operation" },
          field: { type: "string", description: "Field name for distinct" },
        },
        required: ["collection", "operation"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "describe_collection",
      description: "Get inferred field information for a specific collection, including types and nullability.",
      parameters: {
        type: "object",
        properties: {
          collection_name: {
            type: "string",
            description: "Name of the collection to describe",
          },
        },
        required: ["collection_name"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "list_collections",
      description: "List all collections in the database with their field counts.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "search_chat_history",
      description: "Search through previous chat messages using full-text search. Useful for recalling past conversations about specific topics.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search query",
          },
          session_id: {
            type: "string",
            description: "Optional: limit search to a specific session",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "recall_memory",
      description: "Search through stored memories about user preferences, database patterns, and past insights.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "What to search for in memories",
          },
        },
        required: ["query"],
      },
    },
  },
];

const dynamoToolDefinitions = [
  {
    type: "function" as const,
    function: {
      name: "execute_dynamo",
      description: "Execute a DynamoDB command against the connected tables. Use this for all data retrieval and analysis. Prefer Query over Scan. Read-only unless write mode is enabled.",
      parameters: {
        type: "object",
        properties: {
          operation: {
            type: "string",
            description: "Operation name (listTables, describeTable, query, scan, getItem, batchGetItem, putItem, updateItem, deleteItem, batchWriteItem)",
          },
          table: { type: "string", description: "Table name (required for most operations)" },
          tableName: { type: "string", description: "Alternative table name field" },
          key: { type: "object", description: "Primary key for get/update/delete" },
          keys: { type: "array", items: { type: "object" }, description: "Keys for batchGetItem (with table)" },
          item: { type: "object", description: "Item for putItem" },
          requestItems: { type: "object", description: "Batch request items for batchGetItem/batchWriteItem" },
          keyConditionExpression: { type: "string", description: "Key condition expression for Query" },
          filterExpression: { type: "string", description: "Filter expression for Query/Scan" },
          projectionExpression: { type: "string", description: "Projection expression for Query/Scan/Get" },
          expressionAttributeNames: { type: "object", description: "Expression attribute names map" },
          expressionAttributeValues: { type: "object", description: "Expression attribute values map" },
          indexName: { type: "string", description: "Secondary index name" },
          limit: { type: "number", description: "Limit items returned" },
          exclusiveStartKey: { type: "object", description: "Pagination start key" },
          exclusiveStartTableName: { type: "string", description: "Start table name for listTables pagination" },
          consistentRead: { type: "boolean", description: "Use strongly consistent reads" },
          scanIndexForward: { type: "boolean", description: "Sort order for Query on sort key" },
          updateExpression: { type: "string", description: "Update expression for updateItem" },
          conditionExpression: { type: "string", description: "Condition expression for put/update/delete" },
          returnValues: { type: "string", description: "ReturnValues for update/delete" },
        },
        required: ["operation"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "describe_table",
      description: "Get key and attribute information for a DynamoDB table.",
      parameters: {
        type: "object",
        properties: {
          table_name: {
            type: "string",
            description: "Name of the table to describe",
          },
        },
        required: ["table_name"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "list_tables",
      description: "List all DynamoDB tables with their key counts.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "search_chat_history",
      description: "Search through previous chat messages using full-text search. Useful for recalling past conversations about specific topics.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search query",
          },
          session_id: {
            type: "string",
            description: "Optional: limit search to a specific session",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "recall_memory",
      description: "Search through stored memories about user preferences, database patterns, and past insights.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "What to search for in memories",
          },
        },
        required: ["query"],
      },
    },
  },
];

export function getToolDefinitions(connType: DbConnection["type"]) {
  if (connType === "mongodb") return mongoToolDefinitions;
  if (connType === "dynamodb") return dynamoToolDefinitions;
  return toolDefinitions;
}
