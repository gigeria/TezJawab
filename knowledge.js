/**
 * knowledge.js - Dynamic knowledge base fetcher for ReplyGenie.
 * ReplyGenie - Created by Ahmad Bin Shafi.
 *
 * Supports TWO knowledge sources, both optional:
 *
 *   1. KNOWLEDGE_FILE (static file) - read once at startup. Backwards compat.
 *   2. KNOWLEDGE_URL  (live website) - fetched, parsed, cached, and refreshed
 *      every KNOWLEDGE_REFRESH_HOURS hours. Great for keeping the bot's
 *      business context in sync with your live website (e.g. startnest.pk).
 *
 * If both are configured, their text is concatenated (file first, then URL).
 *
 * The URL fetcher is HTML-aware: it strips <script>, <style>, <nav>,
 * <footer>, <header> blocks and extracts visible text. For a contact,
 * pricing, or about page, this gives clean usable context.
 */

const fs = require('fs');
const path = require('path');
const axios = require('axios');
const config = require('./config');

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let fileKnowledge = '';
let urlKnowledge = '';
let lastUrlFetchAt = 0;
let lastUrlFetchError = '';
let refreshTimer = null;

// ---------------------------------------------------------------------------
// File loader (called once at startup, same logic as before)
// ---------------------------------------------------------------------------

function loadFileKnowledge() {
  if (!config.KNOWLEDGE_FILE) return '';

  const filePath = path.isAbsolute(config.KNOWLEDGE_FILE)
    ? config.KNOWLEDGE_FILE
    : path.resolve(process.cwd(), config.KNOWLEDGE_FILE);

  if (!fs.existsSync(filePath)) {
    console.warn(`[ReplyGenie][KB] Knowledge file not found: ${filePath}`);
    return '';
  }

  try {
    const content = fs.readFileSync(filePath, 'utf8').trim();
    console.log(`[ReplyGenie][KB] Loaded file (${content.length} chars): ${filePath}`);
    return content;
  } catch (err) {
    console.error(`[ReplyGenie][KB] Failed to read file: ${err.message}`);
    return '';
  }
}

// ---------------------------------------------------------------------------
// URL fetcher + HTML text extractor
// ---------------------------------------------------------------------------

/**
 * Strip HTML tags and return clean visible text.
 * Removes <script>, <style>, <nav>, <footer>, <header>, <noscript> entirely
 * (along with their content), then strips remaining tags and collapses
 * whitespace. Decodes common HTML entities.
 */
function extractTextFromHtml(html) {
  if (!html) return '';

  // Remove entire blocks we don't want as "knowledge".
  const blockPattern = /<(script|style|nav|footer|header|noscript|svg|form|button|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi;
  let cleaned = html.replace(blockPattern, ' ');

  // Remove HTML comments.
  cleaned = cleaned.replace(/<!--[\s\S]*?-->/g, ' ');

  // Convert <br>, <p>, <div>, <li> to newlines so we keep some structure.
  cleaned = cleaned.replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)\b[^>]*>/gi, '\n');

  // Remove all remaining tags.
  cleaned = cleaned.replace(/<[^>]+>/g, ' ');

  // Decode the most common HTML entities.
  const entities = {
    '&nbsp;': ' ',
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
    '&apos;': "'",
    '&hellip;': '...',
    '&mdash;': '—',
    '&ndash;': '–',
    '&rsquo;': "'",
    '&lsquo;': "'",
    '&ldquo;': '"',
    '&rdquo;': '"',
  };
  cleaned = cleaned.replace(/&[a-z#0-9]+;/gi, (m) => entities[m.toLowerCase()] || ' ');

  // Collapse whitespace.
  cleaned = cleaned
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();

  return cleaned;
}

/**
 * Fetch the configured KNOWLEDGE_URL, extract text, and cache it.
 * Failures are logged but never crash the bot - we just keep using
 * whatever we had before (or empty string if first fetch).
 */
async function refreshUrlKnowledge() {
  if (!config.KNOWLEDGE_URL) return;

  console.log(`[ReplyGenie][KB] Fetching live knowledge from: ${config.KNOWLEDGE_URL}`);

  try {
    const response = await axios.get(config.KNOWLEDGE_URL, {
      timeout: 20000,
      maxRedirects: 5,
      headers: {
        // Some sites serve different content to bots vs browsers.
        'User-Agent': 'ReplyGenie/1.2 (Knowledge Fetcher; +https://startnest.pk)',
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'en,ur;q=0.9',
      },
      responseType: 'text',
    });

    const html = typeof response.data === 'string' ? response.data : String(response.data);
    const text = extractTextFromHtml(html);

    if (!text || text.length < 50) {
      throw new Error('Extracted text was empty or too short');
    }

    // Cap to a sane size so we don't blow up the system prompt.
    const maxLen = 8000;
    const trimmed = text.length > maxLen ? text.slice(0, maxLen) + '\n...[truncated]' : text;

    urlKnowledge = trimmed;
    lastUrlFetchAt = Date.now();
    lastUrlFetchError = '';
    console.log(`[ReplyGenie][KB] Live knowledge refreshed (${urlKnowledge.length} chars).`);
  } catch (err) {
    lastUrlFetchError = err.message;
    console.error(`[ReplyGenie][KB] Failed to fetch live knowledge: ${err.message}`);
    if (!urlKnowledge) {
      console.warn('[ReplyGenie][KB] Will retry on next refresh cycle.');
    } else {
      console.warn('[ReplyGenie][KB] Keeping previously cached version.');
    }
  }
}

/**
 * Start a periodic refresh timer so the bot's knowledge stays in sync with
 * the live website. Interval is KNOWLEDGE_REFRESH_HOURS hours.
 */
function startRefreshTimer() {
  if (!config.KNOWLEDGE_URL) return;
  if (refreshTimer) return;

  const intervalMs = Math.max(1, config.KNOWLEDGE_REFRESH_HOURS) * 60 * 60 * 1000;
  refreshTimer = setInterval(() => {
    refreshUrlKnowledge().catch(() => {});
  }, intervalMs);
  // Don't keep the event loop alive just for this timer.
  if (refreshTimer.unref) refreshTimer.unref();
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Returns the combined knowledge base text (file + url).
 * Called by ai.js when composing the system prompt.
 */
function getKnowledge() {
  const parts = [];
  if (fileKnowledge) parts.push(fileKnowledge);
  if (urlKnowledge) parts.push(urlKnowledge);
  return parts.join('\n\n').trim();
}

function getStatus() {
  return {
    fileConfigured: !!config.KNOWLEDGE_FILE,
    fileChars: fileKnowledge.length,
    urlConfigured: !!config.KNOWLEDGE_URL,
    urlChars: urlKnowledge.length,
    lastUrlFetchAt,
    lastUrlFetchError,
    refreshHours: config.KNOWLEDGE_REFRESH_HOURS,
  };
}

/**
 * Force a refresh now (used by dashboard /api/refresh-kb).
 */
async function refreshNow() {
  await refreshUrlKnowledge();
  return getStatus();
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

async function init() {
  fileKnowledge = loadFileKnowledge();
  await refreshUrlKnowledge();
  startRefreshTimer();
}

module.exports = {
  init,
  getKnowledge,
  getStatus,
  refreshNow,
  extractTextFromHtml, // exported for testing
};
