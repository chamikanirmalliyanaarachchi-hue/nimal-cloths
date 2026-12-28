import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "WhatsApp AI Assistant Demo",
  description: "Sinhala WhatsApp AI sales & order automation demo",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", margin: 0, padding: "2rem", background: "#f8fafc", color: "#0f172a" }}>
        {children}
      </body>
    </html>
  );
}
