const READ_ONLY_PATTERNS = /^\s*(SELECT|EXPLAIN|SHOW|DESCRIBE|DESC|PRAGMA|WITH\s+[\s\S]*?SELECT)\b/i;

const WRITE_PATTERNS = /^\s*(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE|VACUUM|REINDEX|ATTACH|DETACH)\b/i;

export interface SafetyResult {
  safe: boolean;
  reason?: string;
  statementType: string;
}

export function validateQuery(sql: string, allowWrites = false): SafetyResult {
  const trimmed = sql.trim();

  if (!trimmed) {
    return { safe: false, reason: "Empty query", statementType: "EMPTY" };
  }

  // Strip comments
  const stripped = trimmed
    .replace(/--.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .trim();

  if (!stripped) {
    return { safe: false, reason: "Query contains only comments", statementType: "COMMENT" };
  }

  // Check for multiple statements (semicolon-separated)
  const statements = stripped.split(";").filter((s) => s.trim().length > 0);
  if (statements.length > 1) {
    return { safe: false, reason: "Multiple statements not allowed", statementType: "MULTI" };
  }

  const statement = statements[0]!.trim();

  if (READ_ONLY_PATTERNS.test(statement)) {
    const match = statement.match(/^\s*(\w+)/);
    return { safe: true, statementType: match?.[1]?.toUpperCase() ?? "SELECT" };
  }

  if (WRITE_PATTERNS.test(statement)) {
    const match = statement.match(/^\s*(\w+)/);
    const type = match?.[1]?.toUpperCase() ?? "WRITE";

    if (allowWrites) {
      return { safe: true, statementType: type };
    }
    return {
      safe: false,
      reason: `Write operation '${type}' is not allowed in read-only mode. Ask the user to enable write mode.`,
      statementType: type,
    };
  }

  return { safe: false, reason: `Unrecognized statement type`, statementType: "UNKNOWN" };
}

const MONGO_READ_OPS = new Set(["find", "aggregate", "countDocuments", "distinct"]);
const MONGO_WRITE_OPS = new Set(["insertOne", "insertMany", "updateOne", "updateMany", "deleteOne", "deleteMany"]);
const MONGO_SUPPORTED_OPS = new Set([...MONGO_READ_OPS, ...MONGO_WRITE_OPS, "estimatedDocumentCount", "listCollections"]);
const MONGO_OP_ALIASES = new Map<string, string>([
  ["find", "find"],
  ["aggregate", "aggregate"],
  ["countdocuments", "countDocuments"],
  ["distinct", "distinct"],
  ["insertone", "insertOne"],
  ["insertmany", "insertMany"],
  ["updateone", "updateOne"],
  ["updatemany", "updateMany"],
  ["deleteone", "deleteOne"],
  ["deletemany", "deleteMany"],
  ["estimateddocumentcount", "estimatedDocumentCount"],
  ["listcollections", "listCollections"],
]);

function parseMongoCommand(command: unknown): { cmd?: Record<string, unknown>; error?: string } {
  if (typeof command === "string") {
    try {
      return { cmd: JSON.parse(command) as Record<string, unknown> };
    } catch (err: any) {
      return { error: `Invalid JSON: ${err.message}` };
    }
  }
  if (command && typeof command === "object") {
    return { cmd: command as Record<string, unknown> };
  }
  return { error: "Command must be an object or JSON string" };
}

function pipelineHasWriteStages(pipeline: unknown): boolean {
  if (!Array.isArray(pipeline)) return false;
  return pipeline.some((stage) => {
    if (!stage || typeof stage !== "object") return false;
    return "$out" in (stage as Record<string, unknown>) || "$merge" in (stage as Record<string, unknown>);
  });
}

export function validateMongoCommand(command: unknown, allowWrites = false): SafetyResult {
  const parsed = parseMongoCommand(command);
  if (parsed.error || !parsed.cmd) {
    return { safe: false, reason: parsed.error ?? "Invalid command", statementType: "INVALID" };
  }

  const opRaw = parsed.cmd.operation;
  const operationInput = typeof opRaw === "string" ? opRaw.trim() : "";
  const operation = MONGO_OP_ALIASES.get(operationInput.toLowerCase()) ?? operationInput;
  if (operationInput && operation !== operationInput) {
    parsed.cmd.operation = operation;
  }
  if (!operation) {
    return { safe: false, reason: "Missing MongoDB operation", statementType: "UNKNOWN" };
  }
  if (!MONGO_SUPPORTED_OPS.has(operation)) {
    return { safe: false, reason: `Unsupported MongoDB operation: ${operation}`, statementType: "UNKNOWN" };
  }

  if (operation !== "listCollections" && operation !== "estimatedDocumentCount") {
    const collection = parsed.cmd.collection;
    if (typeof collection !== "string" || !collection.trim()) {
      return { safe: false, reason: "MongoDB command must include a collection name", statementType: operation.toUpperCase() };
    }
  }

  if (MONGO_WRITE_OPS.has(operation)) {
    if (!allowWrites) {
      return {
        safe: false,
        reason: `Write operation '${operation}' is not allowed in read-only mode. Ask the user to enable write mode.`,
        statementType: operation.toUpperCase(),
      };
    }
  }

  if (operation === "aggregate" && !allowWrites) {
    if (pipelineHasWriteStages(parsed.cmd.pipeline)) {
      return {
        safe: false,
        reason: "Aggregation pipelines with $out or $merge require write mode.",
        statementType: operation.toUpperCase(),
      };
    }
  }

  return { safe: true, statementType: operation.toUpperCase() };
}

const DYNAMO_READ_OPS = new Set([
  "listTables",
  "describeTable",
  "query",
  "scan",
  "getItem",
  "batchGetItem",
]);
const DYNAMO_WRITE_OPS = new Set([
  "putItem",
  "updateItem",
  "deleteItem",
  "batchWriteItem",
]);
const DYNAMO_SUPPORTED_OPS = new Set([...DYNAMO_READ_OPS, ...DYNAMO_WRITE_OPS]);
const DYNAMO_OP_ALIASES = new Map<string, string>([
  ["listtables", "listTables"],
  ["describetable", "describeTable"],
  ["query", "query"],
  ["scan", "scan"],
  ["getitem", "getItem"],
  ["batchgetitem", "batchGetItem"],
  ["putitem", "putItem"],
  ["updateitem", "updateItem"],
  ["deleteitem", "deleteItem"],
  ["batchwriteitem", "batchWriteItem"],
]);

function parseDynamoCommand(command: unknown): { cmd?: Record<string, unknown>; error?: string } {
  if (typeof command === "string") {
    try {
      return { cmd: JSON.parse(command) as Record<string, unknown> };
    } catch (err: any) {
      return { error: `Invalid JSON: ${err.message}` };
    }
  }
  if (command && typeof command === "object") {
    return { cmd: command as Record<string, unknown> };
  }
  return { error: "Command must be an object or JSON string" };
}

export function validateDynamoCommand(command: unknown, allowWrites = false): SafetyResult {
  const parsed = parseDynamoCommand(command);
  if (parsed.error || !parsed.cmd) {
    return { safe: false, reason: parsed.error ?? "Invalid command", statementType: "INVALID" };
  }

  const opRaw = parsed.cmd.operation;
  const operationInput = typeof opRaw === "string" ? opRaw.trim() : "";
  const operation = DYNAMO_OP_ALIASES.get(operationInput.toLowerCase()) ?? operationInput;
  if (operationInput && operation !== operationInput) {
    parsed.cmd.operation = operation;
  }
  if (!operation) {
    return { safe: false, reason: "Missing DynamoDB operation", statementType: "UNKNOWN" };
  }
  if (!DYNAMO_SUPPORTED_OPS.has(operation)) {
    return { safe: false, reason: `Unsupported DynamoDB operation: ${operation}`, statementType: "UNKNOWN" };
  }

  const tableName = parsed.cmd.table ?? parsed.cmd.tableName;
  if (!["listTables", "batchGetItem", "batchWriteItem"].includes(operation)) {
    if (typeof tableName !== "string" || !tableName.trim()) {
      return { safe: false, reason: "DynamoDB command must include a table name", statementType: operation.toUpperCase() };
    }
  }

  if (operation === "getItem" || operation === "updateItem" || operation === "deleteItem") {
    if (!parsed.cmd.key || typeof parsed.cmd.key !== "object") {
      return { safe: false, reason: "DynamoDB command must include a key object", statementType: operation.toUpperCase() };
    }
  }

  if (operation === "putItem") {
    if (!parsed.cmd.item || typeof parsed.cmd.item !== "object") {
      return { safe: false, reason: "DynamoDB command must include an item object", statementType: operation.toUpperCase() };
    }
  }

  if (operation === "updateItem") {
    const updateExpression = parsed.cmd.updateExpression;
    if (typeof updateExpression !== "string" || !updateExpression.trim()) {
      return { safe: false, reason: "DynamoDB update requires updateExpression", statementType: operation.toUpperCase() };
    }
  }

  if (operation === "batchGetItem") {
    if (!parsed.cmd.requestItems && !parsed.cmd.keys && !parsed.cmd.table && !parsed.cmd.tableName) {
      return { safe: false, reason: "BatchGetItem requires requestItems or table+keys", statementType: operation.toUpperCase() };
    }
  }

  if (operation === "batchWriteItem") {
    if (!parsed.cmd.requestItems) {
      return { safe: false, reason: "BatchWriteItem requires requestItems", statementType: operation.toUpperCase() };
    }
  }

  if (operation === "query" || operation === "scan") {
    if (typeof parsed.cmd.limit !== "number") {
      parsed.cmd.limit = 50;
    }
  }

  if (DYNAMO_WRITE_OPS.has(operation)) {
    if (!allowWrites) {
      return {
        safe: false,
        reason: `Write operation '${operation}' is not allowed in read-only mode. Ask the user to enable write mode.`,
        statementType: operation.toUpperCase(),
      };
    }
  }

  return { safe: true, statementType: operation.toUpperCase() };
}
