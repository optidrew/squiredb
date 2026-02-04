import React from "react";
import { Box, Text } from "ink";
import SelectInput from "ink-select-input";
import type { SavedConnection } from "../db/local-store.ts";

interface WelcomeScreenProps {
  connections: SavedConnection[];
  onNewConnection: () => void;
  onSelectConnection: (conn: SavedConnection) => void;
}

const BANNER = `
 ___             _          ___  ___
/ __|  __ _ _  _(_)_ _ ___ |   \\| _ )
\\__ \\ / _\` | || | | '_/ -_)| |) | _ \\
|___/ \\__, |\\_,_|_|_| \\___||___/|___/
         |_|
`;

export function WelcomeScreen({ connections, onNewConnection, onSelectConnection }: WelcomeScreenProps) {
  const items = [
    { label: "New Connection", value: "new" },
    ...connections.slice(0, 5).map((c) => ({
      label: `${c.name} (${c.type}${c.host ? ` - ${c.host}` : ""})`,
      value: c.id,
    })),
  ];

  const handleSelect = (item: { value: string }) => {
    if (item.value === "new") {
      onNewConnection();
      return;
    }
    const conn = connections.find((c) => c.id === item.value);
    if (conn) onSelectConnection(conn);
  };

  return (
    <Box flexDirection="column" paddingX={2}>
      <Text color="cyan">{BANNER}</Text>
      <Text color="gray">Natural language database assistant</Text>
      <Box marginY={1} />
      <Text bold>Select a connection:</Text>
      <Box marginTop={1}>
        <SelectInput items={items} onSelect={handleSelect} />
      </Box>
    </Box>
  );
}
