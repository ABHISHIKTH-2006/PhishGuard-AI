import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { analyzeEmail } from './src/shared/analyzer.ts';
import type { EmailInput, ScannedEmail } from './src/shared/types.ts';
import { fetchGmailViaImap, stripHtmlToPlainText } from './server/imapClient.ts';
import { askMarley } from './server/marleyAgent.ts';
import { createExtensionZip, createProjectZip } from './server/zipBuilder.ts';

const app = express();
const PORT = Number(process.env.PORT || 3000);

// Limit request body to avoid abuse while allowing up to 20 scanned emails for Marley context
app.use(express.json({ limit: '2mb' }));

// CORS middleware allowing Gmail Chrome Extension & local development
app.use((req: Request, res: Response, next) => {
  const origin = req.headers.origin;
  const isAllowedOrigin =
    !origin ||
    origin === 'https://mail.google.com' ||
    origin.startsWith('chrome-extension://') ||
    origin.startsWith('http://localhost:') ||
    origin.startsWith('http://127.0.0.1:') ||
    (process.env.APP_URL && origin === process.env.APP_URL);

  if (origin && isAllowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

// Helper: safe string truncation
function safeStr(value: unknown, maxLen = 10000): string {
  if (typeof value !== 'string') return '';
  return value.slice(0, maxLen);
}

// Helper: decode base64url from Gmail API
function decodeBase64Url(data: string): string {
  try {
    const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
    return Buffer.from(normalized, 'base64').toString('utf8');
  } catch {
    return '';
  }
}

interface GmailMessagePart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailMessagePart[];
}

function extractGmailBody(payload?: GmailMessagePart): string {
  if (!payload) return '';
  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return decodeBase64Url(payload.body.data);
  }
  if (payload.parts && payload.parts.length > 0) {
    for (const part of payload.parts) {
      if (part.mimeType === 'text/plain' && part.body?.data) {
        return decodeBase64Url(part.body.data);
      }
    }
    for (const part of payload.parts) {
      const nested = extractGmailBody(part);
      if (nested) return nested;
    }
  }
  if (payload.mimeType === 'text/html' && payload.body?.data) {
    return stripHtmlToPlainText(decodeBase64Url(payload.body.data));
  }
  if (payload.body?.data) {
    return stripHtmlToPlainText(decodeBase64Url(payload.body.data));
  }
  return '';
}

function parseFromHeader(raw: string): { name: string; email: string } {
  const angle = raw.match(/^(.*?)\s*<([^>]+)>$/);
  if (angle) {
    return {
      name: angle[1].replace(/^"|"$/g, '').trim() || angle[2].split('@')[0],
      email: angle[2].trim().toLowerCase(),
    };
  }
  const emailOnly = raw.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  if (emailOnly) {
    return { name: emailOnly[0].split('@')[0], email: emailOnly[0].toLowerCase() };
  }
  return { name: raw.trim() || 'Unknown', email: '' };
}

function formatDateLabel(rawDate: string): string {
  const d = new Date(rawDate);
  if (Number.isNaN(d.getTime())) return rawDate.slice(0, 20) || 'Recent';
  return d.toLocaleString('en-IN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// 1. Health endpoint
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    service: 'PhishGuard AI',
    marleyAiConfigured: Boolean(process.env.GEMINI_API_KEY),
    supportedModes: ['demo', 'paste', 'gmail-oauth', 'gmail-imap', 'extension'],
    timestamp: new Date().toISOString(),
  });
});

// 2. Explainable analysis endpoint (used by paste analyzer and Chrome extension)
app.post('/api/analyze', (req: Request, res: Response) => {
  const body = req.body as Partial<EmailInput> | undefined;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ error: 'Invalid request payload.' });
    return;
  }

  const input: EmailInput = {
    senderName: safeStr(body.senderName, 200),
    senderEmail: safeStr(body.senderEmail, 300),
    subject: safeStr(body.subject, 500),
    body: safeStr(body.body, 15000),
    snippet: safeStr(body.snippet, 1000),
    source: body.source || 'paste',
    scanDepth: body.scanDepth || (body.body && body.body.length > 140 ? 'full' : 'row-snippet'),
    attachments: Array.isArray(body.attachments)
      ? body.attachments.filter((a): a is string => typeof a === 'string').slice(0, 10)
      : [],
  };

  if (!input.subject && !input.body && !input.snippet && !input.senderEmail) {
    res.status(400).json({ error: 'Please provide at least an email subject, sender, or body text to scan.' });
    return;
  }

  const analysis = analyzeEmail(input);
  res.json({ analysis });
});

// 3. Gmail scan endpoint: supports OAuth Bearer token (primary) and App Password IMAP (hackathon fallback)
app.post('/api/gmail/scan', async (req: Request, res: Response) => {
  const mode = req.body?.mode === 'imap' ? 'imap' : 'oauth';
  const maxResults = Math.max(1, Math.min(20, Number(req.body?.limit || 15)));

  if (mode === 'imap') {
    const email = safeStr(req.body?.email, 250);
    const appPassword = safeStr(req.body?.appPassword, 100);
    // Explicitly never log or persist email/appPassword!
    try {
      const rawEmails = await fetchGmailViaImap(email, appPassword, maxResults, 16000);
      const scanned: ScannedEmail[] = rawEmails.map((m) => {
        const analysis = analyzeEmail({
          senderName: m.senderName,
          senderEmail: m.senderEmail,
          subject: m.subject,
          body: m.body,
          snippet: m.snippet,
          source: 'gmail-imap',
          scanDepth: 'full',
        });
        return {
          id: m.id,
          senderName: m.senderName,
          senderEmail: m.senderEmail,
          subject: m.subject,
          body: m.body,
          snippet: m.snippet,
          date: m.date,
          source: 'gmail-imap',
          scanDepth: 'full',
          analysis,
        };
      });

      res.json({
        source: 'gmail-imap',
        count: scanned.length,
        emails: scanned,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to connect to Gmail via IMAP.';
      res.status(400).json({ error: message });
    }
    return;
  }

  // Primary mode: Google OAuth 2.0 Bearer access token (gmail.readonly)
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Missing Google sign-in token. Please connect with Google first.' });
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 16000);

  try {
    const listUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${maxResults}&labelIds=INBOX`;
    const listResp = await fetch(listUrl, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });

    if (listResp.status === 401 || listResp.status === 403) {
      res.status(401).json({
        error: 'Your Google session expired or lacks read-only Gmail access. Please sign in with Google again.',
      });
      return;
    }

    if (!listResp.ok) {
      res.status(502).json({ error: 'Gmail API returned an error. Try again or use Demo Inbox.' });
      return;
    }

    const listData = (await listResp.json()) as { messages?: Array<{ id: string }> };
    const messageRefs = listData.messages || [];

    const fetched = await Promise.all(
      messageRefs.map(async (ref): Promise<ScannedEmail | null> => {
        try {
          const msgResp = await fetch(
            `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(ref.id)}?format=full`,
            {
              headers: { Authorization: `Bearer ${token}` },
              signal: controller.signal,
            }
          );
          if (!msgResp.ok) return null;
          const msg = (await msgResp.json()) as {
            id: string;
            snippet?: string;
            payload?: GmailMessagePart & { headers?: Array<{ name: string; value: string }> };
          };
          const headers = msg.payload?.headers || [];
          const getHeader = (name: string) =>
            headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || '';

          const from = parseFromHeader(getHeader('From'));
          const subject = getHeader('Subject') || '(No subject)';
          const rawDate = getHeader('Date');
          const extractedBody = extractGmailBody(msg.payload).slice(0, 10000);
          const snippet = stripHtmlToPlainText(msg.snippet || '').slice(0, 200);
          const body = extractedBody || snippet;

          const analysis = analyzeEmail({
            senderName: from.name,
            senderEmail: from.email,
            subject,
            body,
            snippet,
            source: 'gmail-oauth',
            scanDepth: extractedBody.length > 100 ? 'full' : 'row-snippet',
          });

          return {
            id: `gmail-${msg.id}`,
            senderName: from.name,
            senderEmail: from.email,
            subject,
            body,
            snippet: snippet || body.slice(0, 140),
            date: formatDateLabel(rawDate),
            source: 'gmail-oauth',
            scanDepth: extractedBody.length > 100 ? 'full' : 'row-snippet',
            analysis,
          };
        } catch {
          return null;
        }
      })
    );

    const scanned = fetched.filter((item): item is ScannedEmail => item !== null);
    res.json({
      source: 'gmail-oauth',
      count: scanned.length,
      emails: scanned,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      res.status(504).json({ error: 'Gmail scan timed out. Venue Wi-Fi may be slow — switch to Demo Inbox anytime.' });
    } else {
      res.status(502).json({ error: 'Could not reach Gmail right now. Please try again or use Demo Inbox.' });
    }
  } finally {
    clearTimeout(timeout);
  }
});

// 4. Marley evidence-grounded AI agent chat endpoint
app.post('/api/marley', async (req: Request, res: Response) => {
  const question = safeStr(req.body?.question, 1000).trim();
  const emails = Array.isArray(req.body?.emails) ? (req.body.emails as ScannedEmail[]).slice(0, 25) : [];
  const selectedEmailId = typeof req.body?.selectedEmailId === 'string' ? req.body.selectedEmailId : undefined;

  if (!question) {
    res.status(400).json({ error: 'Please ask Marley a question.' });
    return;
  }

  const reply = await askMarley(question, emails, selectedEmailId);
  res.json(reply);
});

// 5. Safe ZIP download routes (excludes node_modules, .git, dist, and secret .env files)
app.get('/api/download/extension', (_req: Request, res: Response) => {
  try {
    const zip = createExtensionZip(process.cwd());
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="phishguard-chrome-extension.zip"');
    res.setHeader('Content-Length', String(zip.length));
    res.send(zip);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to build extension zip.' });
  }
});

app.get('/api/download/project', (_req: Request, res: Response) => {
  try {
    const zip = createProjectZip(process.cwd());
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="phishguard-ai.zip"');
    res.setHeader('Content-Length', String(zip.length));
    res.send(zip);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to build project zip.' });
  }
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PhishGuard AI server listening on http://localhost:${PORT}`);
  });
}

void startServer();
