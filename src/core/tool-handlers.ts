import type { DbConnection } from "../db/connector.ts";
import type { SchemaInfo } from "./schema-introspector.ts";
import { validateQuery } from "./query-safety.ts";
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
    case "describe_table":
      return describeTable(args.table_name as string, ctx);
    case "list_tables":
      return listTables(ctx);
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

async function describeTable(tableName: string, ctx: ToolContext): Promise<ToolResult> {
  const table = ctx.schema.tables.find(
    (t) => t.name.toLowerCase() === tableName.toLowerCase(),
  );
  if (!table) {
    return { success: false, error: `Table '${tableName}' not found` };
  }
  return { success: true, data: table };
}

async function listTables(ctx: ToolContext): Promise<ToolResult> {
  const tables = ctx.schema.tables.map((t) => ({
    name: t.name,
    schema: t.schema,
    columnCount: t.columns.length,
  }));
  return { success: true, data: tables };
}

async function explainQueryPlan(sql: string, ctx: ToolContext): Promise<ToolResult> {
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
