export interface StockItem {
  SKU?: string | number;
  Name?: string;
  Color?: string;
  Size?: string;
  Price?: number | string;
  Qty?: number | string;
  Notes?: string;
}

export interface NewOrderPayload {
  customerPhone: string;
  customerName: string;
  address: string;
  item: string;
  size: string;
  color: string;
  qty: number;
  totalLkr: number;
}

const STOCK_CACHE_TTL_MS = 60 * 1000; // Cache stock for 60s to avoid slow Apps Script calls

const globalCache = globalThis as typeof globalThis & {
  __waStockCache?: { items: StockItem[]; fetchedAt: number };
};

export async function fetchStockItems(): Promise<StockItem[]> {
  const url = process.env.SHEETS_WEBAPP_URL;
  if (!url) {
    console.warn("SHEETS_WEBAPP_URL is not configured; returning empty stock list.");
    return [];
  }

  // Return cached stock if fresh (saves ~2-3 seconds per message!)
  const cached = globalCache.__waStockCache;
  if (cached && Date.now() - cached.fetchedAt < STOCK_CACHE_TTL_MS) {
    return cached.items;
  }

  try {
    const res = await fetch(url, {
      method: "GET",
      cache: "no-store",
    });

    if (!res.ok) {
      throw new Error(`Sheets GET failed with status ${res.status}`);
    }

    const data = await res.json();
    const items: StockItem[] = Array.isArray(data.items) ? data.items : [];
    globalCache.__waStockCache = { items, fetchedAt: Date.now() };
    return items;
  } catch (err) {
    console.error("Failed to fetch stock from Google Sheets:", err);
    return cached ? cached.items : [];
  }
}

export async function saveOrderToSheet(order: NewOrderPayload): Promise<boolean> {
  const url = process.env.SHEETS_WEBAPP_URL;
  if (!url) {
    console.warn("SHEETS_WEBAPP_URL is not configured; skipping order save.");
    return false;
  }

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(order),
      redirect: "follow",
    });

    if (!res.ok) {
      throw new Error(`Sheets POST failed with status ${res.status}`);
    }

    const data = await res.json();
    return Boolean(data.ok);
  } catch (err) {
    console.error("Failed to save order to Google Sheets:", err);
    return false;
  }
}
