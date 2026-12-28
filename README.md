# WhatsApp AI Clothing Shop Demo (Sinhala + Voice)

Zero-cost MVP stack:
- **Next.js 15 (Vercel Free Tier)** — WhatsApp webhook server
- **Meta WhatsApp Cloud API** — Free test number (up to 5 test recipients)
- **Gemini API** — Understands Sinhala, Singlish, English, voice notes, and product photos
- **Gemini 3.8 Flash TTS** — Sends natural Sinhala voice note replies
- **Google Sheets + Apps Script** — Live Stock lookup & Order logging (no GCP service account needed!)

## Setup Steps

### 1. Google Sheets (Stock & Orders)
1. Create a Google Sheet with two tabs named **exactly**: `Stock` and `Orders`.
2. Add Row 1 headers to `Stock`:
   `SKU | Name | Color | Size | Price | Qty | Notes`
   Add 2–3 sample rows (e.g., `TS01 | Black Oversized Shirt | Black | 2XL | 3500 | 10 | Cotton`).
3. Add Row 1 headers to `Orders`:
   `Timestamp | CustomerPhone | CustomerName | Address | Item | Size | Color | Qty | TotalLKR | Status`
4. Open **Extensions → Apps Script**, paste `google-sheet/Code.gs`, save.
5. Click **Deploy → New deployment → Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone**
6. Copy the generated Web App URL into `SHEETS_WEBAPP_URL`.

### 2. Google AI Studio (Gemini API Key)
1. Go to https://aistudio.google.com/apikey and create a free API key.
2. Put it in `GEMINI_API_KEY`.

### 3. Meta WhatsApp Cloud API (Free Test Number)
1. Go to https://developers.facebook.com/apps and create a Business app.
2. Add **WhatsApp** product → **API Setup**.
3. Copy your **Temporary Access Token** → `WHATSAPP_TOKEN`.
4. Copy your **Phone Number ID** → `WHATSAPP_PHONE_NUMBER_ID`.
5. Add your own WhatsApp number as a test recipient.

### 4. Deploy to Vercel
1. Push this folder to GitHub and import it into Vercel.
2. Copy all variables from `.env.example` into **Vercel → Settings → Environment Variables**.
3. Deploy! Copy your live URL (`https://your-project.vercel.app/api/webhook`).

### 5. Connect Webhook in Meta
1. In Meta Developers → **WhatsApp → Configuration → Webhook**:
   - Callback URL: `https://your-project.vercel.app/api/webhook`
   - Verify token: exact same value as `WHATSAPP_VERIFY_TOKEN`
2. Click **Verify and save**.
3. Under **Webhook fields**, subscribe to **messages**.

### 6. Test!
Send a Sinhala/Singlish text, voice note, or shirt photo to the Meta test number and check your WhatsApp reply + `Orders` tab in Google Sheets.
