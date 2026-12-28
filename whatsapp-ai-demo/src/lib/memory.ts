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

const globalStore = globalThis as typeof globalThis & {
  __waChatHistory?: Map<string, StoredConversation>;
};

function getStore(): Map<string, StoredConversation> {
  if (!globalStore.__waChatHistory) {
    globalStore.__waChatHistory = new Map<string, StoredConversation>();
  }
  return globalStore.__waChatHistory;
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
