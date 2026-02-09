import Table from "cli-table3";
import type { SchemaInfo } from "../core/schema-introspector.ts";

export function formatSchemaOverview(schema: SchemaInfo): string {
  const table = new Table({
    head: [schema.dbType === "MongoDB" ? "Collection" : "Table", "Columns", "Primary Key"],
    style: { head: ["cyan"] },
  });

  for (const t of schema.tables) {
    const pk = t.columns
      .filter((c) => c.is_primary_key)
      .map((c) => c.name)
      .join(", ") || "—";
    const prefix = t.schema && t.schema !== "public" ? `${t.schema}.` : "";
    table.push([`${prefix}${t.name}`, t.columns.length.toString(), pk]);
  }

  return table.toString();
}

export function formatQueryResults(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return "(no rows returned)";

  const columns = Object.keys(rows[0]!);
  const maxWidth = Math.min(Math.floor((process.stdout.columns || 120) / columns.length) - 3, 40);

  const table = new Table({
    head: columns,
    style: { head: ["cyan"] },
    colWidths: columns.map(() => Math.max(maxWidth, 8)),
    wordWrap: true,
  });

  const displayRows = rows.slice(0, 50);
  for (const row of displayRows) {
    table.push(
      columns.map((col) => {
        const val = row[col];
        if (val === null || val === undefined) return "NULL";
        const str = String(val);
        return str.length > maxWidth * 2 ? str.substring(0, maxWidth * 2 - 3) + "..." : str;
      }),
    );
  }

  let result = table.toString();
  if (rows.length > 50) {
    result += `\n... and ${rows.length - 50} more rows`;
  }
  return result;
}

export function formatTableDetail(table: { name: string; columns: Array<{ name: string; type: string; nullable: boolean; is_primary_key: boolean; default_value: string | null }> }): string {
  const t = new Table({
    head: ["Column", "Type", "Nullable", "PK", "Default"],
    style: { head: ["cyan"] },
  });

  for (const col of table.columns) {
    t.push([
      col.name,
      col.type,
      col.nullable ? "YES" : "NO",
      col.is_primary_key ? "YES" : "",
      col.default_value ?? "",
    ]);
  }

  return t.toString();
}
