import React, { useState, useCallback } from "react";
import { Box, Text, Static } from "ink";
import { StableTextInput } from "./stable-text-input.tsx";
import { StatusBar } from "./status-bar.tsx";
import { sendMessage, type AgentResponse } from "../core/ai-agent.ts";
import { shouldSummarize, summarizeAndStore } from "../core/memory-manager.ts";
import { formatQueryResults } from "../utils/formatting.ts";
import type { SchemaInfo } from "../core/schema-introspector.ts";
import type { ToolContext } from "../core/tool-handlers.ts";

interface ChatViewProps {
  schema: SchemaInfo;
  toolContext: ToolContext;
  connectionName: string;
  connectionId: string;
}

interface DisplayMessage {
  role: "user" | "assistant" | "tool";
  content: string;
  toolName?: string;
  queryResults?: Record<string, unknown>[];
}

function MessageRenderer({ msg }: { msg: DisplayMessage }) {
  return (
    <Box flexDirection="column" flexShrink={0}>
      {msg.role === "user" && (
        <Text color="blue" bold wrap="truncate">You: {msg.content}</Text>
      )}
      {msg.role === "tool" && (
        <Box flexDirection="column" flexShrink={0}>
          <Text color="gray" dimColor>
            {"  "}[{msg.toolName ?? "tool"}]
          </Text>
          {msg.content.split("\n").map((line, i) => (
            <Text key={i} color="gray" dimColor wrap="truncate">    {line}</Text>
          ))}
        </Box>
      )}
      {msg.role === "assistant" && (
        <Box flexDirection="column" flexShrink={0}>
          <Text color="green">SquireDB:</Text>
          {msg.content.split("\n").map((line, i) => (
            <Text key={i} color="green" wrap="truncate">  {line}</Text>
          ))}
        </Box>
      )}
      {msg.queryResults && msg.queryResults.length > 0 && (
        <Box flexDirection="column" flexShrink={0} marginLeft={4}>
          {formatQueryResults(msg.queryResults).split("\n").map((line, i) => (
            <Text key={i} wrap="truncate">{line}</Text>
          ))}
          <Text>{msg.queryResults.length} row{msg.queryResults.length !== 1 ? "s" : ""} returned</Text>
        </Box>
      )}
      <Text>{" "}</Text>
    </Box>
  );
}

export function ChatView({ schema, toolContext, connectionName, connectionId }: ChatViewProps) {
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState("");
  const [tokenCount, setTokenCount] = useState(0);

  const handleSubmit = useCallback(
    async (value: string) => {
      const trimmed = value.trim();
      if (!trimmed || loading) return;

      setInput("");
      setMessages((prev) => [...prev, { role: "user", content: trimmed }]);
      setLoading(true);
      setLoadingStatus("Thinking...");

      try {
        const response: AgentResponse = await sendMessage(
          trimmed,
          schema,
          toolContext,
          (name, args) => {
            setLoadingStatus(`Running ${name}...`);
            if (name === "execute_sql" && typeof args.sql === "string") {
              setMessages((prev) => [
                ...prev,
                {
                  role: "tool",
                  toolName: name,
                  content: `SQL\n${args.sql}`,
                },
              ]);
            } else if (name === "execute_mongo") {
              setMessages((prev) => [
                ...prev,
                {
                  role: "tool",
                  toolName: name,
                  content: `Mongo\n${JSON.stringify(args, null, 2)}`,
                },
              ]);
            } else if (name === "execute_dynamo") {
              setMessages((prev) => [
                ...prev,
                {
                  role: "tool",
                  toolName: name,
                  content: `DynamoDB\n${JSON.stringify(args, null, 2)}`,
                },
              ]);
            } else if (name === "describe_table" && typeof args.table_name === "string") {
              setMessages((prev) => [
                ...prev,
                {
                  role: "tool",
                  toolName: name,
                  content: `Table: ${args.table_name}`,
                },
              ]);
            } else if (name === "describe_collection" && typeof args.collection_name === "string") {
              setMessages((prev) => [
                ...prev,
                {
                  role: "tool",
                  toolName: name,
                  content: `Collection: ${args.collection_name}`,
                },
              ]);
            } else if (name === "list_tables") {
              setMessages((prev) => [
                ...prev,
                {
                  role: "tool",
                  toolName: name,
                  content: "Listing tables...",
                },
              ]);
            } else if (name === "list_collections") {
              setMessages((prev) => [
                ...prev,
                {
                  role: "tool",
                  toolName: name,
                  content: "Listing collections...",
                },
              ]);
            } else if (name === "explain_query_plan" && typeof args.sql === "string") {
              setMessages((prev) => [
                ...prev,
                {
                  role: "tool",
                  toolName: name,
                  content: `Explain SQL\n${args.sql}`,
                },
              ]);
            } else if (name === "search_chat_history" && typeof args.query === "string") {
              setMessages((prev) => [
                ...prev,
                {
                  role: "tool",
                  toolName: name,
                  content: `Search: ${args.query}`,
                },
              ]);
            } else if (name === "recall_memory" && typeof args.query === "string") {
              setMessages((prev) => [
                ...prev,
                {
                  role: "tool",
                  toolName: name,
                  content: `Recall: ${args.query}`,
                },
              ]);
            }
          },
          (name, result) => {
            if ((name === "execute_sql" || name === "execute_mongo" || name === "execute_dynamo") && result && typeof result === "object" && "success" in (result as any)) {
              const toolResult = result as { success: boolean; data?: { rows: Record<string, unknown>[] }; error?: string };
              if (toolResult.success && toolResult.data?.rows) {
                setMessages((prev) => [
                  ...prev,
                  {
                    role: "tool" as const,
                    content: `Query returned ${toolResult.data!.rows.length} rows`,
                    toolName: name,
                    queryResults: toolResult.data!.rows,
                  },
                ]);
              }
            }
          },
        );

        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: response.content },
        ]);
        setTokenCount((prev) => prev + response.tokensUsed);

        if (shouldSummarize(toolContext.sessionId)) {
          summarizeAndStore(toolContext.sessionId, connectionId).catch(() => {});
        }
      } catch (err: any) {
        setMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content: `Error: ${err.message}. Make sure your OPENAI_API_KEY is set.`,
          },
        ]);
      } finally {
        setLoading(false);
        setLoadingStatus("");
      }
    },
    [loading, schema, toolContext, connectionId],
  );

  return (
    <Box flexDirection="column">
      {messages.length === 0 && !loading && (
        <Box paddingX={2} marginY={1}>
          <Text color="gray">
            Ask a question about your database in natural language.
            {"\n"}Examples: "Show me the 10 most recent users" or "What tables have a created_at column?"
          </Text>
        </Box>
      )}

      <Static items={messages}>
        {(msg, index) => <MessageRenderer key={index} msg={msg} />}
      </Static>

      {loading && (
        <Box paddingX={2}>
          <Text color="gray" dimColor>... {loadingStatus}</Text>
        </Box>
      )}

      <Box paddingX={2} borderStyle="round" borderColor="cyan">
        <Text color="cyan">{"> "}</Text>
        <StableTextInput
          value={input}
          onChange={setInput}
          onSubmit={handleSubmit}
          placeholder="Ask about your database..."
        />
      </Box>

      <StatusBar
        connectionName={connectionName}
        connectionType={toolContext.conn.type}
        tokenCount={tokenCount}
      />
    </Box>
  );
}
