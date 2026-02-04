import { homedir } from "node:os";
import { join } from "node:path";

export const APP_DIR = join(homedir(), ".squiredb");
export const DB_PATH = join(APP_DIR, "data.db");

export const OPENAI_API_KEY = process.env.OPENAI_API_KEY ?? "";
export const DEFAULT_MODEL = "gpt-5-mini";

export function getModel(): string {
  return process.env.SQUIREDB_MODEL ?? DEFAULT_MODEL;
}

export const MAX_CONTEXT_MESSAGES = 30;
export const MEMORY_TRIGGER_INTERVAL = 20;
