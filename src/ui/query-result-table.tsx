import React from "react";
import { Box, Text } from "ink";
import { formatQueryResults } from "../utils/formatting.ts";

interface QueryResultTableProps {
  rows: Record<string, unknown>[];
  statementType?: string;
}

export function QueryResultTable({ rows, statementType }: QueryResultTableProps) {
  if (rows.length === 0) {
    return (
      <Box paddingLeft={4}>
        <Text color="gray">(no rows returned)</Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" paddingLeft={4}>
      <Text>{formatQueryResults(rows)}</Text>
      <Text color="gray">{rows.length} row{rows.length !== 1 ? "s" : ""} returned</Text>
    </Box>
  );
}
