# PhishGuard AI — Zeitgeist’26 Hackathon

> **"AI can write perfect phishing. We catch the perfection + the trap."**

PhishGuard AI is an explainable phishing detection system for Indian students, bank/UPI users, and job seekers. It combines:
1. **Web Dashboard** — Demo Inbox, Google OAuth Gmail read-only scanner, one-time IMAP App Password fallback, paste-one-email analyzer, risk gauge, URL table, highlighted risky phrases, and English + Telugu safe actions.
2. **Marley AI Agent** — Answers questions (`"Why is this email red?"`, `"Which emails are dangerous today?"`, `"Is this job email safe?"`) strictly from scanned email evidence. Uses Gemini on the server with an automatic offline evidence-only fallback.
3. **Chrome Extension (Manifest V3)** — Injects green/yellow/red dots + risk percentage beside visible rows in `mail.google.com` without breaking Gmail’s layout.

---

## Folder Structure

```text
├── server.ts                    # Express server + Vite middleware + API routes
├── server/
│   ├── imapClient.ts            # Zero-dependency TLS IMAP reader (never stores/logs passwords)
│   └── marleyAgent.ts           # Marley Gemini Interactions API agent + offline fallback
├── src/
│   ├── shared/
│   │   ├── types.ts             # Shared TypeScript interfaces
│   │   ├── analyzer.ts          # Explainable 0–100 weighted detection engine
│   │   └── demoEmails.ts        # 6 realistic sample emails for zero-failure live demos
│   ├── services/
│   │   └── authService.ts       # Firebase Google OAuth (gmail.readonly) + local demo auth
│   ├── components/
│   │   ├── LandingPage.tsx      # Hero, problem, how it works, colour-dot legend
│   │   ├── AuthView.tsx         # Login/Signup + Quick Demo Login
│   │   ├── ConnectGmailView.tsx # Google OAuth + App Password IMAP fallback + privacy note
│   │   ├── DashboardView.tsx    # Risk summary, search/filter tabs, inbox list
│   │   ├── EvidencePanel.tsx    # Gauge, AI signal, sender/URL checks, EN+TE safe action
│   │   ├── MarleyPanel.tsx      # Evidence-grounded AI chat drawer
│   │   ├── PasteAnalyzerModal.tsx
│   │   ├── ExtensionGuideView.tsx
│   │   └── RiskUI.tsx           # RiskDotBadge, RiskGauge, XSS-safe highlighter
│   └── App.tsx
└── chrome-extension/
    ├── manifest.json            # Manifest V3 config
    ├── content.js               # MutationObserver Gmail row scanner + popover
    ├── content.css              # Isolated dot & popover styles
    ├── popup.html / popup.css / popup.js
    └── icons/                   # icon16.png, icon48.png, icon128.png
```

---

## Run Locally (Node v26 / Windows PowerShell)

1. Install dependencies (if running outside AI Studio):
   ```powershell
   npm.cmd install
   ```
2. Start the server (serves both the dashboard and `/api/*` on port 3000):
   ```powershell
   npm.cmd run dev
   ```
   *(On Node v26+, you can also run `node server.ts` directly for production after `npm.cmd run build`.)*
3. Open **http://localhost:3000** in Chrome.

### Environment Variables (optional)
See `.env.example`:
- `GEMINI_API_KEY`: Enables live Gemini responses inside Marley chat. If omitted or offline, Marley automatically answers from the local scanned evidence so the demo never stops.
- `APP_URL`: Optional origin allowlist URL.

---

## API Endpoints

- `GET /api/health` — Returns server readiness and available scan modes.
- `POST /api/analyze` — Analyzes a single email (`senderName`, `senderEmail`, `subject`, `body`, `snippet`) and returns score, colour, verdict, AI-writing signal, flags, URL table, and English + Telugu safe action.
- `POST /api/gmail/scan` — Scans latest 10–20 inbox messages via:
  - `mode: "oauth"` with `Authorization: Bearer <token>` (`gmail.readonly` scope)
  - `mode: "imap"` with one-time `email` + 16-character `appPassword` over TLS (`imap.gmail.com:993`)
- `POST /api/marley` — Answers user questions strictly from scanned email evidence.

CORS allows `https://mail.google.com`, `chrome-extension://*`, and `localhost`.

---

## Load the Chrome Extension in Chrome

1. Keep the PhishGuard AI server running on `http://localhost:3000` (optional — extension also includes an offline snippet fallback).
2. Open Chrome and navigate to `chrome://extensions`.
3. Enable **Developer mode** (top right toggle).
4. Click **Load unpacked**.
5. Select the `chrome-extension/` folder inside this project.
6. Open `https://mail.google.com` and refresh once. Green, yellow, and red dots + percentages appear beside visible inbox rows and survive scrolling, searching, and opening/closing emails without duplicates.

> **Honest capability note:** In Gmail’s inbox list, the Chrome Extension scans only the visible **sender, subject, and snippet**. Full-body link extraction and AI-writing analysis happen in the PhishGuard AI Dashboard Gmail scan.

---

## How to Create a Gmail App Password (Hackathon Fallback Only)

1. Turn on **2-Step Verification** in your Google Account (`myaccount.google.com/security`).
2. Search for **App passwords**.
3. Create a new password named `PhishGuard Demo`.
4. Copy the 16-character password and paste it into **Connect Gmail → Gmail App Password Fallback**.
5. It is used once over TLS (`imap.gmail.com:993`), cleared immediately from browser state, and **never stored or logged**.

---

## Verified Test Results (6 Demo Inbox Emails)

| Sample Email | Category | Score | Colour & Verdict | Trap Pts | AI Signal (Supporting Only) | Legit Deduction |
| --- | --- | :---: | --- | :---: | :---: | :---: |
| SBI YONO KYC Verification | AI Bank Phishing | **95%** | Red · Phishing | +128 | High (+16) | 0 |
| Infosys Work From Home Offer | Job Scam | **98%** | Red · Phishing | +156 | High (+16) | 0 |
| Amazon Festive Lucky Draw | Lottery Scam | **98%** | Red · Phishing | +148 | High (+12) | 0 |
| Campus Rewards 90% Off | Suspicious Offer | **54%** | Yellow · Suspicious | +54 | Low (0) | 0 |
| NITW Mid-Sem Exam Timetable | College Notice | **0%** | Green · Likely Safe | 0 | Low (0) | -62 |
| HDFC Monthly e-Statement | Bank Statement | **0%** | Green · Likely Safe | 0 | Low (0) | -50 |

*(Note: AI-writing signals are capped at +16 supporting points and never flag an email as phishing alone.)*

---

## 30-Second Judge Demo Script

1. **Demo Inbox first (never debug login live):** Open `http://localhost:3000` → click **Launch Demo Inbox**. Show all 6 emails immediately with Red/Yellow/Green dots + percentages.
2. **Evidence panel:** Click **SBI YONO KYC (95% Red)**. Point out the gauge, sender domain mismatch (`sbi-kyc-verify-online.xyz`), capped AI-writing signal, highlighted phrases, URL risk table, and English + Telugu safe action. Then click **NITW Mid-Sem Timetable (0% Green)** to show verifiable details lowering the score.
3. **Gmail dashboard scan (if Wi-Fi works):** Open **Connect Gmail**, show the official **Connect with Google** read-only option + App Password fallback privacy guarantee.
4. **Chrome Extension dots:** Show the **Chrome Extension** preview or live Gmail tab with dots appearing beside inbox rows.
5. **Marley chat last:** Click **Marley Chat**, ask `"Why is this email red?"` and `"Which emails are dangerous today?"`, showing grounded citations that jump straight back to the flagged emails.

---

## Privacy & Security Safeguards

- Production Gmail access uses Google OAuth 2.0 with read-only scope (`gmail.readonly`); the access token lives in memory only and clears on sign-out.
- IMAP fallback credentials are transmitted once over verified TLS, cleared from UI state immediately, and never saved or logged.
- Email HTML is stripped server-side and rendered strictly as React text nodes (no `dangerouslySetInnerHTML`) to prevent XSS.
- Timeouts and friendly error messages ensure venue Wi-Fi glitches never break the interface.

---

## Honest Limits & Future Work

- **No fake accuracy claim:** This prototype uses explainable weighted heuristics, not a benchmarked ML classifier, so we intentionally do not advertise a fabricated accuracy percentage.
- **Next steps:**
  - Train and evaluate a supervised ML/transformer detector on a labelled phishing dataset (with precision/recall reporting).
  - Parse full email headers for **SPF, DKIM, and DMARC** authentication results.
  - Add real-time **domain-age (WHOIS/RDAP)** checks and redirect-unwrapping for shortened URLs.
  - Complete **Google OAuth production verification** and publish a native **Gmail Workspace Add-on**.
