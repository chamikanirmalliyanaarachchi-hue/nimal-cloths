const GRAPH_API_VERSION = "v21.0";

function getWhatsAppConfig() {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) {
    throw new Error("Missing WHATSAPP_TOKEN or WHATSAPP_PHONE_NUMBER_ID");
  }
  return { token, phoneNumberId };
}

export async function downloadWhatsAppMedia(
  mediaId: string
): Promise<{ base64: string; mimeType: string }> {
  const { token } = getWhatsAppConfig();

  const metaRes = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${mediaId}`,
    {
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  if (!metaRes.ok) {
    throw new Error(`Failed to fetch media metadata: ${metaRes.status}`);
  }
  const meta = (await metaRes.json()) as { url: string; mime_type: string };

  const fileRes = await fetch(meta.url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!fileRes.ok) {
    throw new Error(`Failed to download media bytes: ${fileRes.status}`);
  }

  const arrayBuffer = await fileRes.arrayBuffer();
  const base64 = Buffer.from(arrayBuffer).toString("base64");

  return {
    base64,
    mimeType: meta.mime_type || "application/octet-stream",
  };
}

export async function sendWhatsAppText(to: string, body: string): Promise<void> {
  const { token, phoneNumberId } = getWhatsAppConfig();

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to,
        type: "text",
        text: { body },
      }),
    }
  );

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`WhatsApp text send failed: ${res.status} ${errText}`);
  }
}

export async function sendWhatsAppAudio(
  to: string,
  audioBytes: Buffer,
  mimeType: string = "audio/ogg",
  isVoiceNote: boolean = true
): Promise<void> {
  const { token, phoneNumberId } = getWhatsAppConfig();
  const cleanMime = mimeType.split(";")[0].trim();

  const ext = cleanMime.includes("ogg")
    ? "ogg"
    : cleanMime.includes("mp4")
    ? "m4a"
    : cleanMime.includes("aac")
    ? "aac"
    : "mp3";

  // 1. Upload media to Meta with explicit MIME type
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", cleanMime);
  const blob = new Blob([new Uint8Array(audioBytes)], { type: cleanMime });
  form.append("file", blob, `reply.${ext}`);

  const uploadRes = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${phoneNumberId}/media`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    }
  );

  if (!uploadRes.ok) {
    const errText = await uploadRes.text();
    throw new Error(`WhatsApp media upload failed: ${uploadRes.status} ${errText}`);
  }

  const uploadData = (await uploadRes.json()) as { id: string };

  // 2. Send as native WhatsApp Voice Message (voice: true) when audio is mono OGG/Opus
  const audioPayload: { id: string; voice?: boolean } = {
    id: uploadData.id,
  };
  if (isVoiceNote && cleanMime === "audio/ogg") {
    audioPayload.voice = true;
  }

  const sendRes = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to,
        type: "audio",
        audio: audioPayload,
      }),
    }
  );

  if (!sendRes.ok) {
    const errText = await sendRes.text();
    throw new Error(`WhatsApp audio send failed: ${sendRes.status} ${errText}`);
  }
}
