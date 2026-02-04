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
