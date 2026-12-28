export default function HomePage() {
  const businessName = process.env.BUSINESS_NAME || "Nimal Clothing";
  return (
    <main style={{ maxWidth: 640, margin: "0 auto", background: "#ffffff", padding: "2rem", borderRadius: 12, border: "1px solid #e2e8f0" }}>
      <h1 style={{ marginTop: 0 }}>{businessName} — WhatsApp AI Bot</h1>
      <p>Webhook server is running. Point your Meta WhatsApp Cloud API webhook to:</p>
      <code style={{ display: "block", padding: "0.75rem", background: "#f1f5f9", borderRadius: 8 }}>
        /api/webhook
      </code>
    </main>
  );
}
