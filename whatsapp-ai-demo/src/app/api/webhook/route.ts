import { NextRequest, NextResponse } from "next/server";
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

interface WhatsAppWebhookMessage {
  id: string;
  from: string;
  type: string;
  text?: { body: string };
  image?: { id: string; caption?: string };
  audio?: { id: string; voice?: boolean };
}

/**
 * Meta Webhook Verification (GET)
 */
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

/**
 * Incoming WhatsApp Messages (POST)
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const message: WhatsAppWebhookMessage | undefined =
      body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0];

    // Ignore delivery/read status updates
    if (!message || !message.from) {
      return NextResponse.json({ status: "ignored" }, { status: 200 });
    }

    const customerPhone = message.from;
    let userText = "";
    const mediaList: IncomingMedia[] = [];

    if (message.type === "text" && message.text?.body) {
      userText = message.text.body;
    } else if (message.type === "image" && message.image?.id) {
      userText = message.image.caption || "Customer sent a product photo.";
      const media = await downloadWhatsAppMedia(message.image.id);
      mediaList.push(media);
    } else if (message.type === "audio" && message.audio?.id) {
      const media = await downloadWhatsAppMedia(message.audio.id);
      mediaList.push(media);
    } else {
      await sendWhatsAppText(
        customerPhone,
        "සමාවෙන්න, දැනට text, voice note, සහ photos වලට විතරයි reply කරන්න පුළුවන්."
      );
      return NextResponse.json({ status: "unsupported_type" }, { status: 200 });
    }

    // 1. Fetch live stock from Google Sheets
    const stockItems = await fetchStockItems();

    // 2. Ask Gemini Brain (multimodal)
    const decision = await generateAgentReply({
      text: userText || undefined,
      media: mediaList.length > 0 ? mediaList : undefined,
      stockItems,
    });

    // 3. Log confirmed order into Google Sheets
    if (decision.orderConfirmed && decision.orderDetails) {
      await saveOrderToSheet({
        customerPhone,
        ...decision.orderDetails,
      });
    }

    // 4. Send Voice Reply (if enabled & requested) with safe text fallback
    const voiceEnabled = process.env.ENABLE_VOICE_REPLY === "true";
    let voiceSent = false;

    if (voiceEnabled && decision.shouldSendVoice) {
      try {
        const audioRes = await synthesizeSinhalaVoice(decision.replyText);
        if (audioRes) {
          await sendWhatsAppAudio(
            customerPhone,
            audioRes.audio,
            audioRes.mimeType
          );
          voiceSent = true;
        }
      } catch (audioErr) {
        console.error("Voice reply failed, falling back to text:", audioErr);
      }
    }

    // Always send text if voice wasn't sent (or for confirmed orders so customer gets details in writing)
    if (!voiceSent || decision.orderConfirmed) {
      await sendWhatsAppText(customerPhone, decision.replyText);
    }

    return NextResponse.json({ status: "ok", voiceSent }, { status: 200 });
  } catch (err) {
    console.error("Webhook error:", err);
    return NextResponse.json({ status: "error" }, { status: 200 });
  }
}
