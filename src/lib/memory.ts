export interface ChatTurn {
  role: "user" | "model";
  text: string;
}

interface StoredConversation {
  turns: ChatTurn[];
  updatedAt: number;
}

const MAX_TURNS = 12; // 6 customer + 6 assistant messages
const TTL_MS = 30 * 60 * 1000; // 30 minutes
const DEDUPE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_SEEN_IDS = 500;

const globalStore = globalThis as typeof globalThis & {
  __waChatHistory?: Map<string, StoredConversation>;
  __waSeenMessageIds?: Map<string, number>;
};

function getStore(): Map<string, StoredConversation> {
  if (!globalStore.__waChatHistory) {
    globalStore.__waChatHistory = new Map<string, StoredConversation>();
  }
  return globalStore.__waChatHistory;
}

function getSeenIds(): Map<string, number> {
  if (!globalStore.__waSeenMessageIds) {
    globalStore.__waSeenMessageIds = new Map<string, number>();
  }
  return globalStore.__waSeenMessageIds;
}

/**
 * Returns true if this WhatsApp message.id was already processed recently.
 * Records the ID atomically so duplicate Meta webhook retries are ignored.
 */
export function isDuplicateMessage(messageId: string): boolean {
  if (!messageId) return false;
  const seen = getSeenIds();
  const now = Date.now();

  if (seen.size > MAX_SEEN_IDS) {
    for (const [id, ts] of seen) {
      if (now - ts > DEDUPE_TTL_MS) {
        seen.delete(id);
      }
    }
  }

  const prev = seen.get(messageId);
  if (prev && now - prev < DEDUPE_TTL_MS) {
    return true;
  }

  seen.set(messageId, now);
  return false;
}

export function getChatHistory(phone: string): ChatTurn[] {
  const store = getStore();
  const entry = store.get(phone);
  if (!entry) return [];

  if (Date.now() - entry.updatedAt > TTL_MS) {
    store.delete(phone);
    return [];
  }

  return entry.turns;
}

export function appendChatTurn(
  phone: string,
  role: "user" | "model",
  text: string
): void {
  const store = getStore();
  const existing = getChatHistory(phone);
  const next = [...existing, { role, text }].slice(-MAX_TURNS);
  store.set(phone, { turns: next, updatedAt: Date.now() });
}

export function clearChatHistory(phone: string): void {
  getStore().delete(phone);
}
