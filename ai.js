/**
 * ai.js - Pluggable AI engine for ReplyGenie.
 * ReplyGenie - Created by Ahmad Bin Shafi.
 *
 * Design goals:
 *   - Strategy pattern: one handler function per provider.
 *   - Adding a new AI provider = adding one new entry to PROVIDERS.
 *   - No hardcoded API keys; everything comes from config.js.
 *   - Multi-provider fallback: primary fails -> try next provider in chain.
 *   - Conversation memory: caller passes prior messages so the AI has context.
 *   - Dynamic knowledge base: pulled from KNOWLEDGE_FILE and/or KNOWLEDGE_URL
 *     at runtime via knowledge.js.
 *
 * Supported providers (see example.env for matching config):
 *   - zai      (OpenAI-compatible endpoint)
 *   - groq     (OpenAI-compatible endpoint)
 *   - xai      (OpenAI-compatible endpoint)
 *   - gemini   (Google native generateContent API)
 *   - ollama   (local, OpenAI-compatible)
 */

const axios = require('axios');
const config = require('./config');
const knowledge = require('./knowledge');

// ---------------------------------------------------------------------------
// System prompt assembly
// ---------------------------------------------------------------------------

/**
 * Build the full system prompt by combining:
 *   1. The base SYSTEM_PROMPT (personality / instructions).
 *   2. The dynamic knowledge base (file + live URL).
 *
 * Called per-request (not cached) because the URL knowledge can refresh
 * in the background.
 */
function buildSystemPrompt() {
  const parts = [config.SYSTEM_PROMPT.trim()];

  const kb = knowledge.getKnowledge();
  if (kb) {
    parts.push(
      '\n\n=== BUSINESS KNOWLEDGE BASE ===\n' +
      'Use the information below to answer the user accurately. ' +
      'If the answer is NOT in this knowledge base, reply honestly that ' +
      'you are not sure instead of making things up.\n\n' +
      kb
    );
  }

  return parts.join('\n');
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Truncate a reply to MAX_REPLY_LENGTH to avoid WhatsApp message limits
 * and keep replies scannable on mobile.
 */
function truncateReply(text) {
  if (!text) return '';
  const max = config.MAX_REPLY_LENGTH;
  if (text.length <= max) return text;
  return text.slice(0, max - 3) + '...';
}

/**
 * Extract a clean error message from an axios error.
 * Tries to surface the upstream API's error body first.
 */
function describeAxiosError(err) {
  const status = err?.response?.status;
  const data = err?.response?.data;
  let detail = '';
  if (data) {
    try {
      detail = typeof data === 'string' ? data : JSON.stringify(data);
    } catch (_) {
      detail = String(data);
    }
  }
  detail = (detail || err.message || 'unknown error').slice(0, 500);
  return status ? `HTTP ${status}: ${detail}` : detail;
}

// ---------------------------------------------------------------------------
// Provider request implementations
// ---------------------------------------------------------------------------

/**
 * Generic OpenAI-compatible chat-completion request.
 *
 * Z.ai, Groq, and x.ai all follow the OpenAI format:
 *   POST {baseURL}/chat/completions
 *   Authorization: Bearer {apiKey}
 *
 * @returns {Promise<string>} The assistant's reply text.
 */
async function openAICompatibleRequest({ baseURL, apiKey, model, systemPrompt, messages, extraHeaders = {} }) {
  const url = `${baseURL.replace(/\/+$/, '')}/chat/completions`;

  const response = await axios.post(
    url,
    {
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        ...messages,
      ],
      temperature: 0.7,
      max_tokens: 1024,
    },
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...extraHeaders,
      },
      timeout: config.AI_REQUEST_TIMEOUT_MS,
    }
  );

  const content = response?.data?.choices?.[0]?.message?.content;
  if (!content || !content.trim()) {
    throw new Error('AI returned an empty response');
  }
  return content.trim();
}

/**
 * Google Gemini generateContent request (native API format).
 *
 *   POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={apiKey}
 */
async function geminiRequest({ apiKey, model, systemPrompt, messages }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  // Gemini uses 'user' and 'model' as role names (not 'assistant').
  const contents = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  const body = {
    system_instruction: {
      parts: [{ text: systemPrompt }],
    },
    contents,
    generationConfig: {
      temperature: 0.7,
      maxOutputTokens: 1024,
    },
    // Be conservative on safety to avoid over-blocking normal business replies.
    safetySettings: [
      { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_ONLY_HIGH' },
      { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_ONLY_HIGH' },
      { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_ONLY_HIGH' },
      { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_ONLY_HIGH' },
    ],
  };

  const response = await axios.post(url, body, {
    headers: { 'Content-Type': 'application/json' },
    timeout: config.AI_REQUEST_TIMEOUT_MS,
  });

  // Gemini may return no candidates if safety filters trigger.
  const candidate = response?.data?.candidates?.[0];
  if (!candidate) {
    const blockReason = response?.data?.promptFeedback?.blockReason;
    throw new Error(
      blockReason
        ? `Gemini blocked the request: ${blockReason}`
        : 'Gemini returned no candidates'
    );
  }

  const content = candidate?.content?.parts?.map((p) => p.text).join('').trim();
  if (!content) {
    throw new Error('Gemini returned empty content');
  }
  return content;
}

/**
 * Ollama (local) request. Uses Ollama's built-in OpenAI-compatible endpoint:
 *   POST {baseURL}/v1/chat/completions
 * No Authorization header needed.
 */
async function ollamaRequest({ baseURL, model, systemPrompt, messages }) {
  const url = `${baseURL.replace(/\/+$/, '')}/v1/chat/completions`;

  const response = await axios.post(
    url,
    {
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        ...messages,
      ],
      temperature: 0.7,
      max_tokens: 1024,
    },
    {
      headers: { 'Content-Type': 'application/json' },
      timeout: Math.max(config.AI_REQUEST_TIMEOUT_MS, 60000), // local models can be slow
    }
  );

  const content = response?.data?.choices?.[0]?.message?.content;
  if (!content || !content.trim()) {
    throw new Error('Ollama returned an empty response');
  }
  return content.trim();
}

// ---------------------------------------------------------------------------
// Strategy map - ADD NEW PROVIDERS HERE
// ---------------------------------------------------------------------------

/**
 * Each entry is a function (messages) => Promise<string>.
 * `messages` is an array of {role, content} in OpenAI format (user/assistant alternation).
 * To add a new provider in the future, just add a new key here.
 */
const PROVIDERS = {
  zai: (messages) =>
    openAICompatibleRequest({
      baseURL: config.ZAI_BASE_URL,
      apiKey: config.ZAI_API_KEY,
      model: config.ZAI_MODEL,
      systemPrompt: buildSystemPrompt(),
      messages,
      // Z.ai sometimes requires an App ID alongside the API key.
      // We send it as a custom header; if not set, the header is omitted.
      extraHeaders: config.ZAI_APP_ID
        ? { 'X-App-Id': config.ZAI_APP_ID }
        : {},
    }),

  groq: (messages) =>
    openAICompatibleRequest({
      baseURL: config.GROQ_BASE_URL,
      apiKey: config.GROQ_API_KEY,
      model: config.GROQ_MODEL,
      systemPrompt: buildSystemPrompt(),
      messages,
    }),

  xai: (messages) =>
    openAICompatibleRequest({
      baseURL: config.XAI_BASE_URL,
      apiKey: config.XAI_API_KEY,
      model: config.XAI_MODEL,
      systemPrompt: buildSystemPrompt(),
      messages,
    }),

  gemini: (messages) =>
    geminiRequest({
      apiKey: config.GEMINI_API_KEY,
      model: config.GEMINI_MODEL,
      systemPrompt: buildSystemPrompt(),
      messages,
    }),

  ollama: (messages) =>
    ollamaRequest({
      baseURL: config.OLLAMA_BASE_URL,
      model: config.OLLAMA_MODEL,
      systemPrompt: buildSystemPrompt(),
      messages,
    }),
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * The last provider that successfully produced a reply.
 * Read by bot.js so the dashboard can show "active provider".
 */
let lastActiveProvider = null;
function getLastActiveProvider() {
  return lastActiveProvider;
}

/**
 * Build the full provider chain to try: primary first, then configured fallbacks.
 * Providers without an API key (where one is required) are skipped silently.
 */
function getProviderChain() {
  const chain = [config.AI_PROVIDER, ...config.AI_FALLBACK_PROVIDERS];
  // Dedupe while preserving order.
  const seen = new Set();
  return chain.filter((provider) => {
    if (seen.has(provider)) return false;
    seen.add(provider);

    const handler = PROVIDERS[provider];
    if (typeof handler !== 'function') return false;

    // Skip providers that have no API key configured (only if one is required).
    const requiredKey = {
      zai: 'ZAI_API_KEY',
      groq: 'GROQ_API_KEY',
      gemini: 'GEMINI_API_KEY',
      xai: 'XAI_API_KEY',
    }[provider];
    if (requiredKey && !config[requiredKey]) return false;

    return true;
  });
}

/**
 * Generate a reply for the given incoming WhatsApp message using the
 * configured AI_PROVIDER, with automatic fallback to AI_FALLBACK_PROVIDERS.
 *
 * Strategy:
 *   1. Try the primary provider.
 *   2. If it throws, log the error and try the next fallback in the chain.
 *   3. As soon as ANY provider returns a valid reply, return it.
 *   4. If ALL providers fail, throw a single aggregated error.
 *
 * @param {Array<{role: string, content: string}>} messages - Full conversation
 *   history in OpenAI format (oldest -> newest). Last entry is the new user message.
 * @returns {Promise<string>} The AI-generated reply, truncated to MAX_REPLY_LENGTH.
 * @throws {Error} If every provider in the chain fails.
 */
async function generateReply(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return '';
  }

  const chain = getProviderChain();

  if (chain.length === 0) {
    throw new Error(
      'No usable AI provider available. Check AI_PROVIDER / AI_FALLBACK_PROVIDERS ' +
      'and make sure the matching API keys are set in .env.'
    );
  }

  const errors = [];

  for (const provider of chain) {
    const handler = PROVIDERS[provider];
    try {
      const rawReply = await handler(messages);
      const reply = truncateReply(rawReply);

      if (provider !== config.AI_PROVIDER) {
        console.log(`[ReplyGenie][AI] Primary failed; reply served by fallback: ${provider}`);
      }

      lastActiveProvider = provider;
      return reply;
    } catch (err) {
      const detail = err?.isAxiosError ? describeAxiosError(err) : err.message;
      console.error(`[ReplyGenie][AI] ${provider} request failed: ${detail}`);
      errors.push(`${provider}: ${detail}`);

      // Try next provider in the chain.
    }
  }

  // All providers failed.
  lastActiveProvider = null;
  throw new Error(
    `All AI providers failed (${chain.join(' -> ')}). ` +
    `Errors: ${errors.join(' | ')}`
  );
}

module.exports = {
  generateReply,
  getLastActiveProvider,
  getProviderChain,
  // Exported for testing / introspection:
  buildSystemPrompt,
  PROVIDERS,
};
