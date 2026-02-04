import React from "react";
import { Box, Text } from "ink";
import SelectInput from "ink-select-input";
import type { SavedConnection } from "../db/local-store.ts";

interface ConnectionListProps {
  connections: SavedConnection[];
  onSelect: (conn: SavedConnection) => void;
  onBack: () => void;
}

export function ConnectionList({ connections, onSelect, onBack }: ConnectionListProps) {
  if (connections.length === 0) {
    return (
      <Box flexDirection="column" paddingX={2}>
        <Text>No saved connections.</Text>
        <Text color="gray">Press Enter to go back.</Text>
        <SelectInput
          items={[{ label: "Back", value: "back" }]}
          onSelect={() => onBack()}
        />
      </Box>
    );
  }

  const items = [
    ...connections.map((c) => ({
      label: `${c.name} (${c.type}${c.host ? ` @ ${c.host}` : ""})${c.last_connected_at ? ` - last used ${c.last_connected_at}` : ""}`,
      value: c.id,
    })),
    { label: "Back", value: "__back__" },
  ];

  return (
    <Box flexDirection="column" paddingX={2}>
      <Text bold>Saved Connections:</Text>
      <Box marginTop={1}>
        <SelectInput
          items={items}
          onSelect={(item) => {
            if (item.value === "__back__") {
              onBack();
              return;
            }
            const conn = connections.find((c) => c.id === item.value);
            if (conn) onSelect(conn);
          }}
        />
      </Box>
    </Box>
  );
}
