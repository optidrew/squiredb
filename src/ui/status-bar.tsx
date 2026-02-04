import React from "react";
import { Box, Text } from "ink";

interface StatusBarProps {
  connectionName?: string;
  connectionType?: string;
  tokenCount: number;
}

export function StatusBar({ connectionName, connectionType, tokenCount }: StatusBarProps) {
  return (
    <Box borderStyle="single" borderColor="gray" paddingX={1} justifyContent="space-between">
      <Text>
        {connectionName ? (
          <Text color="green">{connectionName}</Text>
        ) : (
          <Text color="gray">Not connected</Text>
        )}
        {connectionType && <Text color="gray"> ({connectionType})</Text>}
      </Text>
      <Text color="gray">
        Tokens: {tokenCount.toLocaleString()} | Ctrl+C to quit
      </Text>
    </Box>
  );
}
