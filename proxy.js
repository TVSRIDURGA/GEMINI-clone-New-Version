const express = require('express');
const fetch = require('node-fetch');
const cors = require('cors');

const path = require('path');
const app = express();
app.use(cors());
app.use(express.json());

const KEY = process.env.GEN_API_KEY;
if (!KEY) {
  console.warn('Warning: GEN_API_KEY environment variable is not set. Requests will likely fail.');
}

const PRIMARY_MODEL = process.env.GEN_MODEL || 'gemini-2.5-flash';
const FALLBACK_MODELS = ['gemini-2.0-flash', 'gemini-2.5-pro'];
const MAX_MODELS_TO_TRY = Number(process.env.MAX_MODELS_TO_TRY || 5);
const RETRY_ON_429 = String(process.env.RETRY_ON_429 || 'false').toLowerCase() === 'true';

function normalizeModelName(name) {
  if (!name) return '';
  return String(name).replace(/^models\//, '');
}

function isTextGenerationModel(name) {
  const model = normalizeModelName(name).toLowerCase();
  if (!model) return false;
  if (!(model.includes('flash') || model.includes('pro'))) return false;

  const blocked = [
    'tts',
    'image',
    'embedding',
    'aqa',
    'vision',
    'live',
    'transcribe',
    'translate',
    'preview',
    'exp',
  ];

  return !blocked.some((token) => model.includes(token));
}

function shouldRetryModel(status) {
  if (status === 404) return true;
  if (status === 400) return true;
  if (status === 429) return RETRY_ON_429;
  return false;
}

let discoveredModelsCache = { expiresAt: 0, models: [] };

async function discoverModels() {
  const now = Date.now();
  if (discoveredModelsCache.expiresAt > now && discoveredModelsCache.models.length) {
    return discoveredModelsCache.models;
  }

  if (!KEY) return [];

  try {
    const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${KEY}`);
    if (!resp.ok) {
      const errText = await resp.text();
      console.warn('Model discovery failed:', resp.status, errText);
      return [];
    }

    const data = await resp.json();
    const models = (data.models || [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => normalizeModelName(m.name))
      .filter(isTextGenerationModel)
      .filter(Boolean);

    discoveredModelsCache = {
      expiresAt: now + 5 * 60 * 1000,
      models,
    };

    console.log('Discovered generateContent models:', models.slice(0, 10));
    return models;
  } catch (e) {
    console.warn('Model discovery exception:', e && e.message ? e.message : e);
    return [];
  }
}

app.post('/api/generate', async (req, res) => {
  try {
    if (!KEY) {
      res.status(500).json({
        error: 'server misconfigured',
        detail: 'GEN_API_KEY is not set in proxy environment',
      });
      return;
    }

    console.log('Proxy received request:', JSON.stringify(req.body).slice(0, 1000));
    const discoveredModels = await discoverModels();
    const modelsToTry = [...new Set([PRIMARY_MODEL, ...FALLBACK_MODELS, ...discoveredModels].map(normalizeModelName).filter(isTextGenerationModel))]
      .slice(0, Math.max(1, MAX_MODELS_TO_TRY));

    if (!modelsToTry.length) {
      res.status(500).json({
        error: 'no compatible models',
        detail: 'No text generation models were available to try.',
      });
      return;
    }

    let finalResp;
    let finalBody = '';
    const attempted = [];

    for (const model of modelsToTry) {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(req.body),
        }
      );

      const body = await resp.text();
      console.log(`Proxy response status from ${model}:`, resp.status);
      attempted.push({ model, status: resp.status });

      finalResp = resp;
      finalBody = body;

      if (resp.ok) break;

      const shouldRetry = shouldRetryModel(resp.status);
      if (!shouldRetry) break;

      if (resp.status === 429 && !RETRY_ON_429) {
        console.warn(`Model ${model} returned 429. Stopping retries to avoid quota-thrashing. Set RETRY_ON_429=true to force fallback.`);
        break;
      }

      console.warn(`Model ${model} returned ${resp.status}. Trying fallback model...`);
    }

    if (finalResp && !finalResp.ok) {
      console.warn('All attempted models failed. Attempts:', attempted);

      if (finalResp.status === 429) {
        let upstreamMessage = '';
        try {
          const parsed = JSON.parse(finalBody);
          upstreamMessage = parsed?.error?.message || '';
        } catch (_) {
          upstreamMessage = '';
        }

        res.status(429).json({
          error: 'rate_limited',
          detail: upstreamMessage || 'Quota/rate limit reached for this API key or project.',
          attempted,
          hint: 'Wait and retry, or switch to a project/key with available quota. You can set GEN_MODEL to a single model and RETRY_ON_429=false (default).',
        });
        return;
      }
    }

    res
      .status(finalResp.status)
      .set('Content-Type', finalResp.headers.get('content-type') || 'text/plain')
      .send(finalBody);
  } catch (err) {
    console.error('Proxy error:', err && err.stack ? err.stack : err);
    res.status(500).json({ error: 'proxy error', detail: String(err && err.message ? err.message : err) });
  }
});

const PORT = process.env.PORT || 3000;

// Serve static files from project root so you can open http://localhost:PORT
app.use(express.static(path.join(__dirname)));

// Fallback to index.html for SPA routes
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, () => console.log(`Proxy + static server listening on http://localhost:${PORT}`));
