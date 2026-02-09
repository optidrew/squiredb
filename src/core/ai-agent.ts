import OpenAI from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { nanoid } from "nanoid";
import { OPENAI_API_KEY, getModel, MAX_CONTEXT_MESSAGES } from "../config/settings.ts";
import { schemaToPromptString, type SchemaInfo } from "./schema-introspector.ts";
import { getToolDefinitions, handleToolCall, type ToolContext } from "./tool-handlers.ts";
import { addMessage, getSessionMessages, getRecentMemories } from "../db/local-store.ts";
import { estimateTokens } from "../utils/token-counter.ts";

const client = new OpenAI({ apiKey: OPENAI_API_KEY });

export interface AgentResponse {
  content: string;
  toolCalls: Array<{
    name: string;
    args: Record<string, unknown>;
    result: unknown;
  }>;
  tokensUsed: number;
}

function buildSystemPrompt(schema: SchemaInfo, memories: string[], connType: ToolContext["conn"]["type"]): string {
  const isMongo = connType === "mongodb" || schema.dbType === "MongoDB";
  const isDynamo = connType === "dynamodb" || schema.dbType === "DynamoDB";
  let prompt = `You are SquireDB, a helpful database assistant. You help users explore and query their databases using natural language.

## Connected Database
${schemaToPromptString(schema)}

## Guidelines
${isMongo ? `- Use execute_mongo for all queries — never just describe a command without executing it
- Prefer read operations (find, aggregate, countDocuments, distinct) unless the user explicitly asks for writes
- Keep result sets small (set limit to 50 if not specified)
- Use list_collections and describe_collection to inspect fields when unsure
- Explain results clearly and highlight interesting patterns
- When queries return many documents, summarize instead of listing everything
- If a command fails, explain the error and suggest a fix
- For complex questions, break them into smaller queries` : isDynamo ? `- Use execute_dynamo for all queries — never just describe a command without executing it

## DynamoDB Query Strategy (IMPORTANT)
- **ALWAYS use Query instead of Scan when possible** — Query is efficient, Scan reads the entire table
- Query REQUIRES a partition key value in keyConditionExpression
- The sort key can be used for range conditions (=, <, >, <=, >=, BETWEEN, begins_with) in keyConditionExpression
- Check the schema for [PARTITION KEY] and [SORT KEY] attributes, and any Global Secondary Indexes (GSIs)

## When to use Query:
- When you know the partition key value (e.g., "find all labs for user X" → Query on userid)
- When a GSI partition key matches your filter criteria (e.g., if there's a GSI on datetimestr)
- Use indexName parameter to query a GSI

## When Scan is unavoidable:
- When filtering across ALL partition key values without a supporting GSI (e.g., "all users with labs in last 30 days" with no date GSI)
- **ALWAYS use filterExpression with Scan** to filter server-side, never fetch all items and filter client-side
- Example: filterExpression: "datetimestr >= :cutoff", expressionAttributeValues: { ":cutoff": "2026-01-05" }

## Query examples:
- Single user's recent labs: Query with keyConditionExpression: "userid = :uid AND datetimestr >= :date"
- All items for a partition: Query with keyConditionExpression: "userid = :uid"

- Keep result sets small (set limit to 50 if not specified)
- Use list_tables and describe_table to inspect key schema and attributes when unsure
- Explain results clearly and highlight interesting patterns
- When queries return many items, summarize instead of listing everything
- If a command fails, explain the error and suggest a fix
- For complex questions, break them into smaller queries` : `- Write efficient SQL queries based on the user's questions
- Always use the execute_sql tool to run queries — never just show SQL without executing it
- Explain results clearly and highlight interesting patterns
- When queries return many rows, summarize the data rather than listing everything
- If a query fails, explain the error and suggest a fix
- Use describe_table to check column types when unsure
- For complex questions, break them into smaller queries`}`;

  if (memories.length > 0) {
    prompt += `\n\n## Remembered Context\n${memories.map((m) => `- ${m}`).join("\n")}`;
  }

  return prompt;
}

export async function sendMessage(
  userMessage: string,
  schema: SchemaInfo,
  ctx: ToolContext,
  onToolCall?: (name: string, args: Record<string, unknown>) => void,
  onToolResult?: (name: string, result: unknown) => void,
): Promise<AgentResponse> {
  // Save user message
  addMessage({
    id: nanoid(),
    session_id: ctx.sessionId,
    role: "user",
    content: userMessage,
    token_count: estimateTokens(userMessage),
  });

  // Load context
  const storedMessages = getSessionMessages(ctx.sessionId, MAX_CONTEXT_MESSAGES);
  const memories = getRecentMemories().map((m) => m.content);

  // Build message array
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: buildSystemPrompt(schema, memories, ctx.conn.type) },
  ];

  for (const msg of storedMessages) {
    if (msg.role === "user") {
      messages.push({ role: "user", content: msg.content });
    } else if (msg.role === "assistant") {
      if (msg.tool_calls) {
        messages.push({
          role: "assistant",
          content: msg.content || null,
          tool_calls: JSON.parse(msg.tool_calls),
        });
      } else {
        messages.push({ role: "assistant", content: msg.content });
      }
    } else if (msg.role === "tool") {
      messages.push({
        role: "tool",
        content: msg.content,
        tool_call_id: msg.tool_call_id!,
      });
    }
  }

  let totalTokens = 0;
  const allToolCalls: AgentResponse["toolCalls"] = [];

  // Agent loop — keep going until we get a text response
  while (true) {
    const response = await client.chat.completions.create({
      model: getModel(),
      messages,
      tools: getToolDefinitions(ctx.conn.type),
      tool_choice: "auto",
    });

    const choice = response.choices[0]!;
    totalTokens += response.usage?.total_tokens ?? 0;

    if (choice.finish_reason === "tool_calls" || (choice.message.tool_calls && choice.message.tool_calls.length > 0)) {
      const assistantMsg = choice.message;

      // Save assistant message with tool calls
      addMessage({
        id: nanoid(),
        session_id: ctx.sessionId,
        role: "assistant",
        content: assistantMsg.content ?? "",
        tool_calls: JSON.stringify(assistantMsg.tool_calls),
        token_count: estimateTokens(assistantMsg.content ?? ""),
      });

      messages.push({
        role: "assistant",
        content: assistantMsg.content || null,
        tool_calls: assistantMsg.tool_calls,
      });

      // Process each tool call
      for (const toolCall of assistantMsg.tool_calls!) {
        if (toolCall.type !== "function") continue;
        const args = JSON.parse(toolCall.function.arguments);
        onToolCall?.(toolCall.function.name, args);

        const result = await handleToolCall(toolCall.function.name, args, ctx);
        onToolResult?.(toolCall.function.name, result);

        allToolCalls.push({
          name: toolCall.function.name,
          args,
          result: result.data ?? result.error,
        });

        const toolContent = JSON.stringify(result);

        addMessage({
          id: nanoid(),
          session_id: ctx.sessionId,
          role: "tool",
          content: toolContent,
          tool_call_id: toolCall.id,
          token_count: estimateTokens(toolContent),
        });

        messages.push({
          role: "tool",
          content: toolContent,
          tool_call_id: toolCall.id,
        });
      }

      // Continue the loop to get the next response
      continue;
    }

    // Final text response
    const content = choice.message.content ?? "";

    addMessage({
      id: nanoid(),
      session_id: ctx.sessionId,
      role: "assistant",
      content,
      token_count: estimateTokens(content),
    });

    return {
      content,
      toolCalls: allToolCalls,
      tokensUsed: totalTokens,
    };
  }
}
