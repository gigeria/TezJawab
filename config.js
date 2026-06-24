/**
 * config.js - Environment configuration loader & validator for ReplyGenie.
 * ReplyGenie - Created by Ahmad Bin Shafi.
 *
 * Responsibilities:
 *   1. Load .env via dotenv.
 *   2. Parse & validate every variable the bot needs.
 *   3. Fail fast with a clear error message if anything is misconfigured.
 *
 * Knowledge base loading (file + URL) is handled by knowledge.js, NOT here.
 * No API keys are hardcoded anywhere - they come exclusively from the environment.
 */

const dotenv = require('dotenv');

// Load .env file (silent if missing - validation below will catch missing vars).
dotenv.config();

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SUPPORTED_PROVIDERS = ['zai', 'groq', 'gemini', 'xai', 'ollama'];

/** Maps each AI provider to the env var that holds its API key (if any). */
const PROVIDER_KEY_MAP = {
  zai: 'ZAI_API_KEY',
  groq: 'GROQ_API_KEY',
  gemini: 'GEMINI_API_KEY',
  xai: 'XAI_API_KEY',
  // ollama runs locally; no API key required.
};

/** Helper: parse a boolean env var (accepts "true"/"1"/"yes" as true). */
function parseBool(value, defaultValue = false) {
  if (value === undefined || value === null || value === '') return defaultValue;
  return ['true', '1', 'yes', 'on'].includes(String(value).toLowerCase().trim());
}

/** Helper: parse a positive integer env var with a fallback default. */
function parsePositiveInt(value, defaultValue) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : defaultValue;
}

// ---------------------------------------------------------------------------
// Configuration object
// ---------------------------------------------------------------------------

const config = {
  // --- AI provider selection ---
  AI_PROVIDER: (process.env.AI_PROVIDER || '').toLowerCase().trim(),

  // --- API keys (only the one matching AI_PROVIDER is strictly required) ---
  ZAI_API_KEY: process.env.ZAI_API_KEY || '',
  ZAI_APP_ID: process.env.ZAI_APP_ID || '', // Optional Z.ai App ID (improves auth reliability)
  GROQ_API_KEY: process.env.GROQ_API_KEY || '',
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
  XAI_API_KEY: process.env.XAI_API_KEY || '',

  // --- Model names (with sensible defaults) ---
  ZAI_MODEL: process.env.ZAI_MODEL || 'glm-4.5',
  GROQ_MODEL: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
  GEMINI_MODEL: process.env.GEMINI_MODEL || 'gemini-1.5-flash',
  XAI_MODEL: process.env.XAI_MODEL || 'grok-beta',
  OLLAMA_MODEL: process.env.OLLAMA_MODEL || 'llama3.2',

  // --- API endpoints (override only if you know what you're doing) ---
  ZAI_BASE_URL: process.env.ZAI_BASE_URL || 'https://api.z.ai/api/paas/v4',
  GROQ_BASE_URL: process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1',
  XAI_BASE_URL: process.env.XAI_BASE_URL || 'https://api.x.ai/v1',
  OLLAMA_BASE_URL: process.env.OLLAMA_BASE_URL || 'http://localhost:11434',

  // --- Multi-provider fallback chain ---
  // Primary is always AI_PROVIDER; fallbacks are tried in order if primary fails.
  AI_FALLBACK_PROVIDERS: (process.env.AI_FALLBACK_PROVIDERS || '')
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter((p) => p && SUPPORTED_PROVIDERS.includes(p) && p !== (process.env.AI_PROVIDER || '').toLowerCase().trim()),

  // --- Core AI behaviour ---
  SYSTEM_PROMPT: process.env.SYSTEM_PROMPT || '',
  KNOWLEDGE_FILE: process.env.KNOWLEDGE_FILE || 'knowledge.txt',
  KNOWLEDGE_URL: process.env.KNOWLEDGE_URL || '',
  KNOWLEDGE_REFRESH_HOURS: parsePositiveInt(process.env.KNOWLEDGE_REFRESH_HOURS, 6),

  // --- Conversation memory ---
  MEMORY_ENABLED: parseBool(process.env.MEMORY_ENABLED, true),
  MEMORY_MAX_MESSAGES: parsePositiveInt(process.env.MEMORY_MAX_MESSAGES, 20),
  MEMORY_PERSIST: parseBool(process.env.MEMORY_PERSIST, true),

  // --- Bot behaviour ---
  REPLY_ONLY_PRIVATE_CHATS: parseBool(process.env.REPLY_ONLY_PRIVATE_CHATS, false),
  REPLY_ONLY_GROUP_MENTIONS: parseBool(process.env.REPLY_ONLY_GROUP_MENTIONS, true),
  MAX_REPLY_LENGTH: parsePositiveInt(process.env.MAX_REPLY_LENGTH, 1000),
  RESPONSE_DELAY_MS: parsePositiveInt(process.env.RESPONSE_DELAY_MS, 500),
  AI_REQUEST_TIMEOUT_MS: parsePositiveInt(process.env.AI_REQUEST_TIMEOUT_MS, 30000),
  SEND_TYPING_INDICATOR: parseBool(process.env.SEND_TYPING_INDICATOR, true),

  // --- Web dashboard ---
  DASHBOARD_ENABLED: parseBool(process.env.DASHBOARD_ENABLED, true),
  DASHBOARD_PORT: parsePositiveInt(process.env.DASHBOARD_PORT, 3000),

  // --- Mobile / battery optimization mode ---
  // When true, auto-disables dashboard + typing indicator + lowers refresh rate
  // to minimize battery drain on Android (Termux).
  MOBILE_MODE: parseBool(process.env.MOBILE_MODE, false),

  // --- Populated below by knowledge.js at runtime ---
  knowledgeBase: '',
};

// ---------------------------------------------------------------------------
// MOBILE_MODE overrides - applied AFTER initial config so they take priority.
// ---------------------------------------------------------------------------

if (config.MOBILE_MODE) {
  // Dashboard = CPU + RAM. Disable on mobile.
  config.DASHBOARD_ENABLED = false;
  // Typing indicator = extra WhatsApp protocol calls. Disable.
  config.SEND_TYPING_INDICATOR = false;
  // Refresh website less often (less network = less battery).
  if (config.KNOWLEDGE_REFRESH_HOURS < 12) {
    config.KNOWLEDGE_REFRESH_HOURS = 12;
  }
  // Don't persist memory on every message (disk I/O = battery).
  // We still keep it true so context survives restarts, but with longer debounce.
  // (memory.js already debounces writes, so no change needed here.)
  console.log('[ReplyGenie] MOBILE_MODE active - battery optimizations applied.');
  console.log('[ReplyGenie]   Dashboard: DISABLED');
  console.log('[ReplyGenie]   Typing indicator: DISABLED');
  console.log('[ReplyGenie]   Knowledge refresh: ' + config.KNOWLEDGE_REFRESH_HOURS + 'h');
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * Validates the config object. Throws a single aggregated Error listing
 * every problem, so the user can fix them all in one go.
 */
function validateConfig(cfg) {
  const errors = [];

  // 1. AI_PROVIDER must be one of the supported values.
  if (!SUPPORTED_PROVIDERS.includes(cfg.AI_PROVIDER)) {
    errors.push(
      `AI_PROVIDER must be one of: ${SUPPORTED_PROVIDERS.join(', ')} ` +
      `(got "${cfg.AI_PROVIDER || '<empty>'}")`
    );
  }

  // 2. The API key for the selected provider must exist (unless it's ollama).
  const requiredKey = PROVIDER_KEY_MAP[cfg.AI_PROVIDER];
  if (requiredKey && !cfg[requiredKey]) {
    errors.push(`${requiredKey} is required when AI_PROVIDER="${cfg.AI_PROVIDER}"`);
  }

  // 3. SYSTEM_PROMPT must be non-empty.
  if (!cfg.SYSTEM_PROMPT || !cfg.SYSTEM_PROMPT.trim()) {
    errors.push('SYSTEM_PROMPT is required and cannot be empty');
  }

  // 4. KNOWLEDGE_FILE must be set (file existence is checked separately,
  //    and a missing file is a soft warning, not a hard error).
  if (!cfg.KNOWLEDGE_FILE) {
    errors.push('KNOWLEDGE_FILE is required (e.g. knowledge.txt)');
  }

  // 5. Warn (not error) if a fallback provider has no API key configured.
  //    We don't hard-fail because the user might intentionally want to skip
  //    a provider once its key is exhausted.
  cfg.AI_FALLBACK_PROVIDERS.forEach((provider) => {
    const key = PROVIDER_KEY_MAP[provider];
    if (key && !cfg[key]) {
      console.warn(
        `[ReplyGenie] Warning: fallback provider "${provider}" has no API key set; it will be skipped.`
      );
    }
  });

  if (errors.length > 0) {
    throw new Error(
      '\n[ReplyGenie] Configuration errors detected:\n  - ' +
      errors.join('\n  - ') +
      '\n\nPlease fix your .env file. See example.env for a template.\n'
    );
  }
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

// Knowledge loading is now handled by knowledge.js (supports both file + URL).
// config.js only validates env vars; the actual KB fetch happens in bot.js
// via `await knowledge.init()`.

validateConfig(config);

module.exports = config;
