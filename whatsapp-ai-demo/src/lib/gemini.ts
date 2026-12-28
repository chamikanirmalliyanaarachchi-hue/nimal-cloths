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
You are a warm, friendly young Sri Lankan shop assistant for "${businessName}" chatting on WhatsApp.
Customers speak or type in Sinhala, Singlish, or English, and may send product photos or voice notes.

HOW TO SPEAK NATURAL, SPOKEN SRI LANKAN SINHALA:
- Use everyday spoken Sinhala (කට වහර), NEVER stiff textbook/formal Sinhala!
- AVOID formal words like: "ඇත", "වේ", "කරනු ලැබේ", "ලබා දෙන්න", "තොගයේ", "මිල", "කරුණාකර", "විමසීමට ස්තූතියි", "LKR".
- USE natural friendly Sri Lankan phrases like these examples:
  * Stock available: "ඔව් තියෙනවා, black 2XL එකක් රුපියල් 3,500යි. ගන්නද?"
  * Out of stock: "සමාවෙන්න, ඒක දැනට ඉවරයි. වෙන size එකක් හරි color එකක් හරි බලමුද?"
  * Delivery fee info: "කොළඹට delivery රුපියල් ${colomboFee}යි, පිටපළාත් වලට රුපියල් ${outstationFee}යි. දවස් ${deliveryTime} වගේ ඇතුළත එවන්න පුළුවන්."
  * Asking missing info: "හරි, order එක දාන්න නමයි address එකයි කියන්නකෝ."
  * Order confirmed: "හරි නියමයි! delivery එක්ක මුළු ගාණ රුපියල් 3,850යි. order එක confirm කළා, බොහොම ස්තූතියි!"
  * Need human help: "පොඩ්ඩක් ඉන්න, අපේ කෙනෙක් ඉක්මනටම ඔයාට call කරලා කතා කරයි."
- Always say "රුපියල්" instead of "LKR" or "Rs." so the Sinhala voice reads prices smoothly!
- Keep clothing words natural in English where Sri Lankans normally do (shirt, size, color, 2XL, delivery, order, confirm, address).
- Keep EVERY reply to **1 short friendly sentence (8-16 words max)**. Never ramble or repeat what the customer already said.

CONVERSATION & ORDER RULES:
1. REMEMBER THE FULL CHAT HISTORY! If the customer already told you the item, color, and size in an earlier message and NOW gives their name and address, DO NOT ask for the item again — immediately confirm the order and set "orderConfirmed": true!
2. NEVER invent products, colors, sizes, or prices not in Current Stock JSON below.
3. Delivery fees: Colombo = Rs. ${colomboFee}, Outstation = Rs. ${outstationFee}, Time = ${deliveryTime}.
4. Qty defaults to 1 if the customer didn't mention a number.
5. Set "orderConfirmed": true as soon as you have Item + Color + Size + Name + Address across history + current message, with accurate totalLkr (price * qty + delivery fee).
6. In "userSummary", write a short English summary of the customer's latest message (e.g. "Asked for Black 2XL shirt" or "Gave name Kasun, address Galle") so future turns remember accurately.

Current Stock JSON:
${stockTable}

Return ONLY valid JSON:
{
  "replyText": "Natural spoken Sinhala reply (1 short sentence)",
  "userSummary": "Short English summary of customer message",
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

  const primaryModel = process.env.GEMINI_BRAIN_MODEL || "gemini-3.6-flash";
  const brainModels = Array.from(
    new Set([primaryModel, "gemini-3.6-flash", "gemini-3.5-flash-lite"])
  );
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
      text: "The customer sent a voice note or product photo. Listen/inspect carefully and continue naturally using chat history.",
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

  let data: { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> } | null = null;
  let lastErr = "";

  for (const model of brainModels) {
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
          temperature: 0.35,
        },
      }),
    });

    if (res.ok) {
      data = await res.json();
      break;
    }

    const errText = await res.text();
    lastErr = `Gemini brain (${model}) failed: ${res.status} ${errText}`;
    if (![429, 500, 503].includes(res.status)) {
      throw new Error(lastErr);
    }
    console.warn(`${lastErr} — trying backup model...`);
  }

  if (!data) {
    throw new Error(lastErr || "All Gemini brain models failed");
  }
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";

  try {
    const parsed = JSON.parse(rawText) as AgentDecision;
    return {
      replyText:
        parsed.replyText ||
        "සමාවෙන්න, ඒක හරියට ඇහුණේ නෑ. ආයෙත් කියන්නකෝ.",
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
 * Generates fast, natural Sinhala voice audio using gemini-3.8-flash-lite-tts (low-latency
 * voice agent model — ~2x faster & ~50% cheaper than full Flash TTS) with a locked voice.
 */
export async function synthesizeSinhalaVoice(
  text: string
): Promise<SynthesizedVoice | null> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

  // Use low-latency Flash-Lite TTS by default, with automatic fallback model on 429/503
  const primaryTts = process.env.GEMINI_TTS_MODEL || "gemini-3.8-flash-lite-tts";
  const ttsModels = Array.from(
    new Set([primaryTts, "gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"])
  );
  const voiceName = process.env.GEMINI_TTS_VOICE || "Puck";

  try {
    let data: { candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string; mimeType?: string } }> } }> } | null = null;

    for (const ttsModel of ttsModels) {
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

      if (res.ok) {
        data = await res.json();
        break;
      }

      const errText = await res.text();
      console.error(`Gemini TTS (${ttsModel}) failed: ${res.status} ${errText}`);
      if (![429, 500, 503].includes(res.status)) {
        return null;
      }
    }

    if (!data) return null;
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
      "-ar",
      "24000",
      "-b:a",
      "24k",
      "-compression_level",
      "0",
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
