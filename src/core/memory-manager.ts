import OpenAI from "openai";
import { nanoid } from "nanoid";
import { OPENAI_API_KEY, getModel, MEMORY_TRIGGER_INTERVAL } from "../config/settings.ts";
import {
  getSessionMessages,
  getSessionMessageCount,
  addMemory,
  getRecentMemories,
} from "../db/local-store.ts";

const client = new OpenAI({ apiKey: OPENAI_API_KEY });

export function shouldSummarize(sessionId: string): boolean {
  const count = getSessionMessageCount(sessionId);
  return count > 0 && count % MEMORY_TRIGGER_INTERVAL === 0;
}

export async function summarizeAndStore(
  sessionId: string,
  connectionId?: string,
  userId = "default",
): Promise<void> {
  const messages = getSessionMessages(sessionId, 40);
  if (messages.length < 10) return;

  // Take the most recent chunk of messages
  const recent = messages.slice(-MEMORY_TRIGGER_INTERVAL);
  const transcript = recent
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => `${m.role}: ${m.content.substring(0, 300)}`)
    .join("\n");

  try {
    const response = await client.chat.completions.create({
      model: getModel(),
      messages: [
        {
          role: "system",
          content: `Extract 1-3 key memories from this conversation that would be useful to remember for future sessions. Focus on:
- User preferences for how they like data presented
- Important database patterns or relationships discovered
- Frequently asked questions or topics
- Corrections the user made

Return each memory as a short, standalone sentence. Return only the memories, one per line. If nothing is worth remembering, return "NONE".`,
        },
        {
          role: "user",
          content: transcript,
        },
      ],
      temperature: 0.3,
    });

    const content = response.choices[0]?.message.content?.trim();
    if (!content || content === "NONE") return;

    const memories = content.split("\n").filter((line) => line.trim().length > 0);
    for (const memory of memories) {
      addMemory({
        id: nanoid(),
        user_id: userId,
        connection_id: connectionId,
        content: memory.replace(/^[-•*]\s*/, "").trim(),
        source_session_id: sessionId,
      });
    }
  } catch {
    // Silently fail — memories are a best-effort feature
  }
}

export function getRelevantMemoriesForPrompt(
  userId = "default",
  limit = 10,
): string[] {
  return getRecentMemories(userId, limit).map((m) => m.content);
}
