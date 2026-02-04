import React from "react";
import { Box, Text } from "ink";

export interface MessageData {
  role: "user" | "assistant" | "tool";
  content: string;
  toolName?: string;
}

export function MessageBubble({ message }: { message: MessageData }) {
  if (message.role === "user") {
    return (
      <Box marginY={0} paddingLeft={2}>
        <Text color="blue" bold>You: </Text>
        <Text>{message.content}</Text>
      </Box>
    );
  }

  if (message.role === "tool") {
    return (
      <Box marginY={0} paddingLeft={4}>
        <Text color="gray" dimColor>
          [{message.toolName ?? "tool"}] {message.content.substring(0, 200)}
          {message.content.length > 200 ? "..." : ""}
        </Text>
      </Box>
    );
  }

  // assistant
  return (
    <Box marginY={0} paddingLeft={2} flexDirection="column">
      <Text color="green" bold>SquireDB: </Text>
      <Box paddingLeft={2}>
        <Text>{message.content}</Text>
      </Box>
    </Box>
  );
}
