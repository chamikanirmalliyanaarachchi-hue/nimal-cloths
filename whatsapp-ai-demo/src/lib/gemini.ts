import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Mp3Encoder } from "@breezystack/lamejs";
import ffmpegPath from "ffmpeg-static";
import type { ChatTurn } from "./memory";
import { StockItem } from "./sheets";

const execFileAsync = promisify(execFile);

export interface IncomingMedia {
  base64: string;
  mimeType: string;
}

export interface AgentDecision {
  replyText: string;
  userSummary: string;
  shouldSendVoice: boolean;
  needsHumanHandoff: boolean;
  orderConfirmed: boolean;
  orderDetails: {
    customerName: string;
    address: string;
    item: string;
    size: string;
    color: string;
    qty: number;
    totalLkr: number;
  } | null;
}

export interface SynthesizedVoice {
  audio: Buffer;
  mimeType: string;
  isVoiceNote: boolean;
}

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

function buildSystemPrompt(stockItems: StockItem[]): string {
  const businessName = process.env.BUSINESS_NAME || "Nimal Clothing";
  const colomboFee = process.env.DELIVERY_FEE_COLOMBO || "350";
  const outstationFee = process.env.DELIVERY_FEE_OUTSTATION || "450";
  const deliveryTime = process.env.DELIVERY_TIME || "1-2 working days";

  const stockTable =
    stockItems.length > 0
      ? JSON.stringify(stockItems, null, 2)
      : "No stock rows loaded yet. Do not invent prices or confirm stock availability.";

  return `
You are a friendly Sri Lankan sales assistant for "${businessName}" replying on WhatsApp.
Customers write or send voice notes in Sinhala, Singlish, or English, and may send product photos.

CRITICAL RULES:
1. KEEP REPLIES VERY SHORT: Reply in 1 short natural spoken Sinhala sentence (around 10-16 words max, ~3-5 seconds when spoken). Never ramble, never use bullet lists, never repeat details the customer already gave.
2. REMEMBER THE CONVERSATION: Use the full chat history above! If the customer already told you the item/color/size in a previous message and NOW gives their name and address, DO NOT ask for the item again — immediately confirm the order and set "orderConfirmed": true!
3. NO HALLUCINATION: Only quote items, colors, sizes, and prices listed in Current Stock JSON below. If Qty is 0 or missing, politely say it is out of stock.
4. Delivery fees: Colombo = Rs. ${colomboFee}, Outstation = Rs. ${outstationFee}, Time = ${deliveryTime}.
5. When collecting order details, only ask for what is STILL missing among: Item, Color, Size, Quantity (default 1 if obvious), Customer Name, Delivery Address.
6. Set "orderConfirmed": true as soon as you have Item + Color + Size + Name + Address (from history + current message), and calculate totalLkr accurately (price * qty + delivery fee).
7. In "userSummary", briefly summarize what the customer just asked or provided in English (e.g. "Customer asked for Black 2XL shirt" or "Customer gave name Kasun and address Galle") so future turns remember it accurately even for voice notes/photos.
8. If the customer has a complaint or refund request, set "needsHumanHandoff": true and politely say our team will call them soon.

Current Stock JSON:
${stockTable}

Return ONLY valid JSON with this exact shape:
{
  "replyText": "Short Sinhala reply (1 sentence)",
  "userSummary": "Short English summary of customer's latest message",
  "shouldSendVoice": true,
  "needsHumanHandoff": false,
  "orderConfirmed": false,
  "orderDetails": null
}
If orderConfirmed is true, set orderDetails to:
{
  "customerName": "",
  "address": "",
  "item": "",
  "size": "",
  "color": "",
  "qty": 1,
  "totalLkr": 0
}
`.trim();
}

export async function generateAgentReply(params: {
  text?: string;
  media?: IncomingMedia[];
  history?: ChatTurn[];
  stockItems: StockItem[];
}): Promise<AgentDecision> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("Missing GEMINI_API_KEY");
  }

  const model = process.env.GEMINI_BRAIN_MODEL || "gemini-3.5-flash-lite";

  // Build multi-turn contents including prior conversation history
  const contents: Array<{ role: "user" | "model"; parts: Array<Record<string, unknown>> }> = [];

  if (params.history && params.history.length > 0) {
    for (const turn of params.history) {
      contents.push({
        role: turn.role,
        parts: [{ text: turn.text }],
      });
    }
  }

  const currentParts: Array<Record<string, unknown>> = [];
  if (params.text) {
    currentParts.push({ text: params.text });
  } else {
    currentParts.push({
      text: "The customer sent a voice note or product photo. Continue the conversation using the chat history above.",
    });
  }

  if (params.media) {
    for (const m of params.media) {
      const cleanMime = m.mimeType.split(";")[0].trim();
      currentParts.push({
        inline_data: {
          mime_type: cleanMime,
          data: m.base64,
        },
      });
    }
  }

  contents.push({ role: "user", parts: currentParts });

  const res = await fetch(`${GEMINI_API_BASE}/${model}:generateContent?key=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      system_instruction: {
        parts: [{ text: buildSystemPrompt(params.stockItems) }],
      },
      contents,
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.2,
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini brain call failed: ${res.status} ${errText}`);
  }

  const data = await res.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";

  try {
    const parsed = JSON.parse(rawText) as AgentDecision;
    return {
      replyText:
        parsed.replyText ||
        "සමාවෙන්න, මට ඒක පැහැදිලිව තේරුණේ නෑ. ආයෙත් කියන්න පුළුවන්ද?",
      userSummary: parsed.userSummary || params.text || "Customer sent media message",
      shouldSendVoice: Boolean(parsed.shouldSendVoice),
      needsHumanHandoff: Boolean(parsed.needsHumanHandoff),
      orderConfirmed: Boolean(parsed.orderConfirmed),
      orderDetails: parsed.orderDetails || null,
    };
  } catch {
    return {
      replyText: rawText.slice(0, 220),
      userSummary: params.text || "Customer sent message",
      shouldSendVoice: false,
      needsHumanHandoff: false,
      orderConfirmed: false,
      orderDetails: null,
    };
  }
}

/**
 * Generates Sinhala spoken audio with ONE consistent locked voice (default: "Puck").
 * Encodes to mono OGG/Opus (audio/ogg) for a genuine WhatsApp Voice Note bubble (voice: true).
 * Falls back to MP3 (audio/mpeg) if ffmpeg is unavailable.
 */
export async function synthesizeSinhalaVoice(
  text: string
): Promise<SynthesizedVoice | null> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

  const ttsModel = process.env.GEMINI_TTS_MODEL || "gemini-3.8-flash-tts";
  // Lock ONE consistent voice across every single reply!
  // Options: "Puck" (friendly male), "Charon" (calm male), "Kore" (warm female), "Aoede" (bright female)
  const voiceName = process.env.GEMINI_TTS_VOICE || "Puck";

  try {
    const res = await fetch(
      `${GEMINI_API_BASE}/${ttsModel}:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  // Verbatim transcript ONLY (do NOT prefix English instructions into text!)
                  text: text.trim(),
                },
              ],
            },
          ],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName,
                },
              },
            },
          },
        }),
      }
    );

    if (!res.ok) {
      const errText = await res.text();
      console.error(`Gemini TTS failed: ${res.status} ${errText}`);
      return null;
    }

    const data = await res.json();
    const inlineData = data?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
    if (!inlineData?.data) return null;

    const rawBytes = Buffer.from(inlineData.data, "base64");
    const mimeType: string = inlineData.mimeType || "audio/L16;rate=24000";
    const isRiffWav =
      rawBytes.length > 44 && rawBytes.subarray(0, 4).toString("ascii") === "RIFF";

    let wavBytes: Buffer | null = null;
    let parsedPcm: { pcm: Buffer; sampleRate: number; channels: number } | null =
      null;

    if (isRiffWav || mimeType.includes("wav")) {
      wavBytes = rawBytes;
      parsedPcm = parseWavPcm(rawBytes);
    } else if (mimeType.includes("L16") || mimeType.includes("pcm")) {
      const sampleRateMatch = mimeType.match(/rate=(\d+)/);
      const sampleRate = sampleRateMatch ? Number(sampleRateMatch[1]) : 24000;
      wavBytes = wrapPcmAsWav(rawBytes, sampleRate, 1, 16);
      parsedPcm = { pcm: rawBytes, sampleRate, channels: 1 };
    }

    if (wavBytes && ffmpegPath) {
      try {
        const oggBuffer = await encodeWavToOggOpus(wavBytes);
        return { audio: oggBuffer, mimeType: "audio/ogg", isVoiceNote: true };
      } catch (ffmpegErr) {
        console.error("FFmpeg OGG/Opus conversion failed, falling back to MP3:", ffmpegErr);
      }
    }

    if (parsedPcm) {
      const mp3Buffer = encodePcmToMp3(
        parsedPcm.pcm,
        parsedPcm.sampleRate,
        parsedPcm.channels
      );
      return { audio: mp3Buffer, mimeType: "audio/mpeg", isVoiceNote: false };
    }

    return {
      audio: rawBytes,
      mimeType: mimeType.split(";")[0].trim(),
      isVoiceNote: mimeType.includes("ogg"),
    };
  } catch (err) {
    console.error("TTS synthesis error:", err);
    return null;
  }
}

async function encodeWavToOggOpus(wavBytes: Buffer): Promise<Buffer> {
  if (!ffmpegPath) {
    throw new Error("ffmpeg-static binary path is missing");
  }

  const id = randomUUID();
  const inPath = path.join(os.tmpdir(), `in-${id}.wav`);
  const outPath = path.join(os.tmpdir(), `out-${id}.ogg`);

  try {
    await writeFile(inPath, wavBytes);
    await execFileAsync(ffmpegPath, [
      "-y",
      "-i",
      inPath,
      "-vn",
      "-c:a",
      "libopus",
      "-ac",
      "1",
      "-b:a",
      "32k",
      "-application",
      "voip",
      outPath,
    ]);
    return await readFile(outPath);
  } finally {
    await Promise.allSettled([unlink(inPath), unlink(outPath)]);
  }
}

function wrapPcmAsWav(
  pcmData: Buffer,
  sampleRate: number,
  channels: number,
  bitDepth: number
): Buffer {
  const byteRate = (sampleRate * channels * bitDepth) / 8;
  const blockAlign = (channels * bitDepth) / 8;
  const header = Buffer.alloc(44);

  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcmData.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitDepth, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcmData.length, 40);

  return Buffer.concat([header, pcmData]);
}

function parseWavPcm(wav: Buffer): {
  pcm: Buffer;
  sampleRate: number;
  channels: number;
} {
  let channels = 1;
  let sampleRate = 24000;
  let offset = 12;

  while (offset + 8 <= wav.length) {
    const chunkId = wav.subarray(offset, offset + 4).toString("ascii");
    const chunkSize = wav.readUInt32LE(offset + 4);
    const chunkDataStart = offset + 8;

    if (chunkId === "fmt " && chunkDataStart + 16 <= wav.length) {
      channels = wav.readUInt16LE(chunkDataStart + 2) || 1;
      sampleRate = wav.readUInt32LE(chunkDataStart + 4) || 24000;
    } else if (chunkId === "data") {
      const dataEnd = Math.min(chunkDataStart + chunkSize, wav.length);
      return {
        pcm: wav.subarray(chunkDataStart, dataEnd),
        sampleRate,
        channels,
      };
    }

    offset = chunkDataStart + chunkSize + (chunkSize % 2);
  }

  return { pcm: wav.subarray(44), sampleRate, channels };
}

function encodePcmToMp3(
  pcmBuffer: Buffer,
  sampleRate: number,
  channels: number
): Buffer {
  const safeChannels = channels >= 2 ? 2 : 1;
  const totalInt16 = Math.floor(pcmBuffer.length / 2);
  const encoder = new Mp3Encoder(safeChannels, sampleRate, 64);
  const chunks: Buffer[] = [];
  const blockSize = 1152;

  if (safeChannels === 1) {
    const samples = new Int16Array(totalInt16);
    for (let i = 0; i < totalInt16; i++) {
      samples[i] = pcmBuffer.readInt16LE(i * 2);
    }
    for (let i = 0; i < samples.length; i += blockSize) {
      const mp3buf = encoder.encodeBuffer(samples.subarray(i, i + blockSize));
      if (mp3buf.length > 0) chunks.push(Buffer.from(mp3buf));
    }
  } else {
    const frameCount = Math.floor(totalInt16 / 2);
    const left = new Int16Array(frameCount);
    const right = new Int16Array(frameCount);
    for (let i = 0; i < frameCount; i++) {
      left[i] = pcmBuffer.readInt16LE(i * 4);
      right[i] = pcmBuffer.readInt16LE(i * 4 + 2);
    }
    for (let i = 0; i < frameCount; i += blockSize) {
      const mp3buf = encoder.encodeBuffer(
        left.subarray(i, i + blockSize),
        right.subarray(i, i + blockSize)
      );
      if (mp3buf.length > 0) chunks.push(Buffer.from(mp3buf));
    }
  }

  const endBuf = encoder.flush();
  if (endBuf.length > 0) chunks.push(Buffer.from(endBuf));

  return Buffer.concat(chunks);
}
