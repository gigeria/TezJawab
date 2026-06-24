/**
 * memory.js - Per-contact conversation memory for ReplyGenie.
 * ReplyGenie - Created by Ahmad Bin Shafi.
 *
 * Problem it solves:
 *   By default, every AI request is stateless - the bot has no idea what
 *   was said 2 messages ago. This module keeps a sliding window of recent
 *   messages per contact so the AI has conversational context.
 *
 * Storage:
 *   - In-memory Map for fast access (resets on restart).
 *   - Optional JSON file persistence (MEMORY_PERSIST=true) so context
 *     survives restarts.
 *
 * Bounds:
 *   - Max messages per contact: MEMORY_MAX_MESSAGES (default 20).
 *   - Max contacts tracked: 1000 (LRU eviction when exceeded).
 */

const fs = require('fs');
const path = require('path');
const config = require('./config');

// ---------------------------------------------------------------------------
// In-memory store
// ---------------------------------------------------------------------------

/**
 * Map<jid, Array<{ role: 'user'|'assistant', content: string, ts: number }>>
 * Newest entries are at the END of each array.
 */
const conversations = new Map();
const MAX_CONTACTS = 1000;

// ---------------------------------------------------------------------------
// Persistence (optional)
// ---------------------------------------------------------------------------

const PERSIST_FILE = path.resolve(process.cwd(), 'memory_store.json');

function loadFromDisk() {
  if (!config.MEMORY_PERSIST) return;
  if (!fs.existsSync(PERSIST_FILE)) return;
  try {
    const raw = fs.readFileSync(PERSIST_FILE, 'utf8');
    const obj = JSON.parse(raw);
    for (const [jid, msgs] of Object.entries(obj)) {
      conversations.set(jid, Array.isArray(msgs) ? msgs : []);
    }
    console.log(`[ReplyGenie][Memory] Loaded ${conversations.size} conversations from disk.`);
  } catch (err) {
    console.warn(`[ReplyGenie][Memory] Failed to load persisted memory: ${err.message}`);
  }
}

let persistTimer = null;
function schedulePersist() {
  if (!config.MEMORY_PERSIST) return;
  if (persistTimer) return; // already scheduled
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      const obj = {};
      for (const [jid, msgs] of conversations.entries()) {
        obj[jid] = msgs;
      }
      fs.writeFileSync(PERSIST_FILE, JSON.stringify(obj, null, 2), 'utf8');
    } catch (err) {
      console.warn(`[ReplyGenie][Memory] Failed to persist memory: ${err.message}`);
    }
  }, 5000); // debounce writes - coalesce bursts into one save
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Get the conversation history for a contact (oldest -> newest).
 * @returns {Array<{role, content, ts}>}
 */
function getHistory(jid) {
  return conversations.get(jid) || [];
}

/**
 * Add a message to a contact's history and enforce the sliding window.
 */
function addMessage(jid, role, content) {
  if (!config.MEMORY_ENABLED) return;

  let history = conversations.get(jid);
  if (!history) {
    history = [];
    conversations.set(jid, history);

    // LRU eviction: if we're tracking too many contacts, drop the oldest one.
    if (conversations.size > MAX_CONTACTS) {
      const oldestJid = conversations.keys().next().value;
      conversations.delete(oldestJid);
    }
  }

  history.push({ role, content, ts: Date.now() });

  // Enforce sliding window.
  while (history.length > config.MEMORY_MAX_MESSAGES) {
    history.shift();
  }

  schedulePersist();
}

/**
 * Clear conversation history for a specific contact (e.g. on "/forget" command).
 */
function clearHistory(jid) {
  conversations.delete(jid);
  schedulePersist();
}

/**
 * Clear ALL conversation history (used by /api/reset-memory dashboard action).
 */
function clearAll() {
  conversations.clear();
  schedulePersist();
}

/**
 * Build the message array to send to the AI:
 *   [...history, user_message]
 *
 * The system prompt is NOT included here; the caller (ai.js) prepends it.
 * We only return the conversation history (without the new user message,
 * which has already been pushed via addMessage before this is called).
 *
 * If `userMessage` is provided and is NOT already the last entry, we append it.
 * This dual-mode API keeps the function safe to call from any context.
 */
function buildMessages(userMessage, jid) {
  const history = getHistory(jid);
  // If history already ends with this exact user message (added by bot.js
  // before calling generateReply), don't duplicate it.
  const last = history[history.length - 1];
  if (last && last.role === 'user' && last.content === userMessage) {
    return history.map((m) => ({ role: m.role, content: m.content }));
  }
  const messages = history.map((m) => ({ role: m.role, content: m.content }));
  messages.push({ role: 'user', content: userMessage });
  return messages;
}

/**
 * Stats for dashboard.
 */
function getStats() {
  let totalMessages = 0;
  for (const msgs of conversations.values()) totalMessages += msgs.length;
  return {
    contactsTracked: conversations.size,
    totalMessages,
  };
}

// Load persisted memory on module init.
loadFromDisk();

module.exports = {
  getHistory,
  addMessage,
  clearHistory,
  clearAll,
  buildMessages,
  getStats,
};
