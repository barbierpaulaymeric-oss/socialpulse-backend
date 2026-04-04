require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { GoogleGenerativeAI } = require('@google/generative-ai');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'client')));

// --- Gemini setup ---
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({
  model: 'gemini-2.5-flash',
  generationConfig: {
    responseMimeType: 'application/json',
    maxOutputTokens: 4096,
  },
});

// --- In-memory rate limiting: 5 free generations/month per email ---
const usageMap = new Map(); // email -> { count, monthKey }

function checkRateLimit(email) {
  const now = new Date();
  const monthKey = `${now.getFullYear()}-${now.getMonth()}`;
  const entry = usageMap.get(email);

  if (!entry || entry.monthKey !== monthKey) {
    usageMap.set(email, { count: 1, monthKey });
    return { allowed: true, remaining: 4 };
  }

  if (entry.count >= 5) {
    return { allowed: false, remaining: 0 };
  }

  entry.count++;
  return { allowed: true, remaining: 5 - entry.count };
}

// --- 3-strategy JSON parse fallback ---
function parseJSON(text) {
  // Strategy 1: direct parse
  try {
    return JSON.parse(text);
  } catch {}

  // Strategy 2: extract from markdown code block
  const codeBlockMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (codeBlockMatch) {
    try {
      return JSON.parse(codeBlockMatch[1].trim());
    } catch {}
  }

  // Strategy 3: find first { ... } bracket pair
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {}
  }

  throw new Error('Failed to parse AI response as JSON');
}

// --- Routes ---

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'SocialPulse AI', timestamp: new Date().toISOString() });
});

// Generate posts
app.post('/api/generate', async (req, res) => {
  try {
    const { brandName, sector, tone, topic, language, email } = req.body;

    // Validation
    if (!brandName || !sector || !tone || !topic || !language || !email) {
      return res.status(400).json({ error: 'All fields are required (brandName, sector, tone, topic, language, email).' });
    }

    // Rate limit
    const limit = checkRateLimit(email.toLowerCase().trim());
    if (!limit.allowed) {
      return res.status(429).json({
        error: 'Monthly free limit reached (5/month). Upgrade to continue.',
        upgradeUrl: '/api/stripe/checkout',
      });
    }

    const lang = language === 'fr' ? 'French' : 'English';
    const prompt = `You are an expert social media content strategist.

Generate social media posts for the following brand:
- Brand name: ${brandName}
- Sector: ${sector}
- Tone: ${tone}
- Topic: ${topic}
- Language: ${lang}

Return a JSON object with EXACTLY these keys:
{
  "linkedinPost": "A professional LinkedIn post (max 1300 chars)",
  "instagramCaption": "An engaging Instagram caption",
  "instagramHashtags": ["array", "of", "relevant", "hashtags"],
  "facebookPost": "A Facebook post optimized for engagement",
  "tweet": "A tweet (max 280 chars)",
  "tiktokHook": "A catchy TikTok hook line (the first 3 seconds)",
  "tiktokScript": "A short TikTok video script (30-60 seconds)"
}

Make each post platform-appropriate. Be creative, compelling, and on-brand.`;

    const result = await model.generateContent(prompt);
    const responseText = result.response.text();
    const posts = parseJSON(responseText);

    res.json({ posts, remaining: limit.remaining });
  } catch (err) {
    console.error('Generate error:', err);
    res.status(500).json({ error: 'Generation failed. Please try again.' });
  }
});

// --- Stripe stubs ---
app.post('/api/stripe/checkout', (_req, res) => {
  res.json({ message: 'Stripe checkout — coming soon', url: null });
});

app.post('/api/stripe/webhook', (_req, res) => {
  res.json({ received: true });
});

// SPA fallback
app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, '..', 'client', 'index.html'));
});

// --- Start ---
const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 SocialPulse AI running on http://0.0.0.0:${PORT}`);
});

// Keep-alive ping (prevent Render free tier sleep)
if (process.env.RENDER_EXTERNAL_URL || process.env.RENDER) {
  setInterval(() => {
    const url = process.env.RENDER_EXTERNAL_URL || `http://localhost:${process.env.PORT || 3000}`;
    fetch(`${url}/api/health`).catch(() => {});
  }, 14 * 60 * 1000);
}
