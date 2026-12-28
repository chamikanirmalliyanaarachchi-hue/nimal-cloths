import { after, NextRequest, NextResponse } from "next/server";
import { fetchStockItems, saveOrderToSheet } from "@/lib/sheets";
import {
  downloadWhatsAppMedia,
  sendWhatsAppAudio,
  sendWhatsAppText,
} from "@/lib/whatsapp";
import {
  generateAgentReply,
  IncomingMedia,
  synthesizeSinhalaVoice,
} from "@/lib/gemini";
import {
  appendChatTurn,
  clearChatHistory,
  getChatHistory,
  isDuplicateMessage,
} from "@/lib/memory";

export const maxDuration = 60;

interface WhatsAppWebhookMessage {
  id: string;
  from: string;
  timestamp?: string;
  type: string;
  text?: { body: string };
  image?: { id: string; caption?: string };
  audio?: { id: string; voice?: boolean };
}

const MAX_MESSAGE_AGE_SECONDS = 90;

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  if (
    mode === "subscribe" &&
    token &&
    token === process.env.WHATSAPP_VERIFY_TOKEN
  ) {
    return new NextResponse(challenge, { status: 200 });
  }

  return NextResponse.json({ error: "Verification failed" }, { status: 403 });
}

async function processIncomingMessage(message: WhatsAppWebhookMessage) {
  const customerPhone = message.from;
  const customerSentVoice = message.type === "audio";
  let userText = "";
  const mediaList: IncomingMedia[] = [];

  // Fetch stock in parallel while downloading media (saves latency!)
  const stockPromise = fetchStockItems();

  if (message.type === "text" && message.text?.body) {
    userText = message.text.body;
  } else if (message.type === "image" && message.image?.id) {
    userText = message.image.caption || "Customer sent a product photo.";
    const media = await downloadWhatsAppMedia(message.image.id);
    mediaList.push(media);
  } else if (customerSentVoice && message.audio?.id) {
    const media = await downloadWhatsAppMedia(message.audio.id);
    mediaList.push(media);
  } else {
    await sendWhatsAppText(
      customerPhone,
      "සමාවෙන්න, දැනට text, voice note, සහ photos වලට විතරයි reply කරන්න පුළුවන්."
    );
    return;
  }

  const stockItems = await stockPromise;
  const history = getChatHistory(customerPhone);

  // Ask Gemini Brain (multimodal + multi-turn history + auto backup model fallback)
  const decision = await generateAgentReply({
    text: userText || undefined,
    media: mediaList.length > 0 ? mediaList : undefined,
    history,
    stockItems,
  });

  // Save conversation & order in parallel with TTS/voice reply!
  const orderPromise =
    decision.orderConfirmed && decision.orderDetails
      ? saveOrderToSheet({
          customerPhone,
          ...decision.orderDetails,
        })
      : Promise.resolve(false);

  if (decision.orderConfirmed && decision.orderDetails) {
    clearChatHistory(customerPhone);
  } else {
    appendChatTurn(customerPhone, "user", decision.userSummary);
    appendChatTurn(customerPhone, "model", decision.replyText);
  }

  // Send strictly ONE reply (voice note if enabled & succeeds, otherwise text fallback).
  // When an order is confirmed, also send a single text receipt for reference.
  const voiceEnabled = process.env.ENABLE_VOICE_REPLY === "true";
  let voiceSent = false;

  if (voiceEnabled && (customerSentVoice || decision.shouldSendVoice)) {
    try {
      const audioRes = await synthesizeSinhalaVoice(decision.replyText);
      if (audioRes) {
        await sendWhatsAppAudio(
          customerPhone,
          audioRes.audio,
          audioRes.mimeType,
          audioRes.isVoiceNote
        );
        voiceSent = true;
      }
    } catch (audioErr) {
      console.error("Voice reply failed, falling back to text:", audioErr);
    }
  }

  if (!voiceSent || decision.orderConfirmed) {
    await sendWhatsAppText(customerPhone, decision.replyText);
  }

  // Ensure Sheets order write finishes before serverless exit
  await orderPromise;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const message: WhatsAppWebhookMessage | undefined =
      body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0];

    if (!message || !message.from) {
      return NextResponse.json({ status: "ignored" }, { status: 200 });
    }

    // 1. Ignore stale retries (protects across serverless cold starts)
    if (message.timestamp) {
      const ageSeconds = Math.floor(Date.now() / 1000) - Number(message.timestamp);
      if (Number.isFinite(ageSeconds) && ageSeconds > MAX_MESSAGE_AGE_SECONDS) {
        return NextResponse.json({ status: "stale_ignored" }, { status: 200 });
      }
    }

    // 2. Ignore duplicate message IDs from Meta webhook retries
    if (isDuplicateMessage(message.id)) {
      return NextResponse.json({ status: "duplicate_ignored" }, { status: 200 });
    }

    // 3. Return HTTP 200 IMMEDIATELY so Meta NEVER times out & retries,
    //    while processing the message cleanly in the background via after().
    after(async () => {
      try {
        await processIncomingMessage(message);
      } catch (err) {
        console.error("Background webhook error:", err);
      }
    });

    return NextResponse.json({ status: "accepted" }, { status: 200 });
  } catch (err) {
    console.error("Webhook parse error:", err);
    return NextResponse.json({ status: "error" }, { status: 200 });
  }
}
