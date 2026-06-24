/**
 * state.js - Shared in-memory state for ReplyGenie bot + dashboard.
 * ReplyGenie - Created by Ahmad Bin Shafi.
 *
 * Both bot.js and server.js import this single source of truth.
 * The bot MUTATES the state object; the dashboard READS it via HTTP/SSE.
 *
 * Every mutation should call broadcast() so connected dashboard clients
 * receive a live update over Server-Sent Events.
 */

const EventEmitter = require('events');

// ---------------------------------------------------------------------------
// In-memory state (no persistence - resets on restart)
// ---------------------------------------------------------------------------

const state = {
  // Connection info
  botStatus: 'starting', // starting | connecting | connected | disconnected | error
  phoneNumber: '',
  connectionMessage: '',
  startedAt: Date.now(),
  qrCode: '', // QR string for dashboard display (empty when not needed)

  // AI providers
  primaryProvider: '',
  fallbackProviders: [],
  activeProvider: '', // last provider that successfully replied

  // Stats
  stats: {
    messagesReceived: 0,
    messagesReplied: 0,
    messagesFailed: 0,
    fallbacksUsed: 0,
  },

  // Recent messages (newest first, capped at MAX_MESSAGES)
  messages: [],
  MAX_MESSAGES: 100,

  // Recent logs (newest first, capped at MAX_LOGS)
  logs: [],
  MAX_LOGS: 200,
};

// ---------------------------------------------------------------------------
// Event emitter for SSE fan-out
// ---------------------------------------------------------------------------

const emitter = new EventEmitter();
emitter.setMaxListeners(100); // multiple dashboard tabs / clients

/**
 * Push a state update to every connected dashboard client.
 * Called by mutator helpers below.
 */
function broadcast() {
  emitter.emit('update', snapshot());
}

// ---------------------------------------------------------------------------
// Mutators
// ---------------------------------------------------------------------------

function setBotStatus(status, message = '') {
  state.botStatus = status;
  state.connectionMessage = message;
  broadcast();
}

function setConnectionInfo(phoneNumber) {
  state.phoneNumber = phoneNumber || '';
  // When connected, clear any pending QR.
  state.qrCode = '';
  broadcast();
}

function setQrCode(qr) {
  state.qrCode = qr || '';
  broadcast();
}

function setProviderConfig(primary, fallbacks) {
  state.primaryProvider = primary;
  state.fallbackProviders = Array.isArray(fallbacks) ? fallbacks : [];
  broadcast();
}

function setActiveProvider(provider) {
  state.activeProvider = provider || '';
  broadcast();
}

function addMessage(entry) {
  // entry: { id, sender, jid, direction, text, provider, timestamp, status }
  state.messages.unshift({
    id: entry.id || String(Date.now() + Math.random()),
    sender: entry.sender || '',
    jid: entry.jid || '',
    direction: entry.direction || 'in', // 'in' | 'out' | 'error'
    text: entry.text || '',
    provider: entry.provider || '',
    timestamp: entry.timestamp || Date.now(),
    status: entry.status || 'sent', // 'received' | 'sent' | 'failed' | 'skipped'
  });
  if (state.messages.length > state.MAX_MESSAGES) {
    state.messages.length = state.MAX_MESSAGES;
  }
  broadcast();
}

function incrementStat(key, by = 1) {
  if (!(key in state.stats)) return;
  state.stats[key] += by;
  broadcast();
}

function addLog(level, message) {
  state.logs.unshift({
    level, // 'info' | 'warn' | 'error'
    message,
    timestamp: Date.now(),
  });
  if (state.logs.length > state.MAX_LOGS) {
    state.logs.length = state.MAX_LOGS;
  }
  broadcast();
}

// ---------------------------------------------------------------------------
// Read-only snapshot (safe to serialize & send over HTTP)
// ---------------------------------------------------------------------------

function snapshot() {
  return {
    botStatus: state.botStatus,
    phoneNumber: state.phoneNumber,
    connectionMessage: state.connectionMessage,
    startedAt: state.startedAt,
    uptimeMs: Date.now() - state.startedAt,
    qrCode: state.qrCode,
    primaryProvider: state.primaryProvider,
    fallbackProviders: [...state.fallbackProviders],
    activeProvider: state.activeProvider,
    stats: { ...state.stats },
    messages: state.messages.slice(0, state.MAX_MESSAGES),
    logs: state.logs.slice(0, state.MAX_LOGS),
  };
}

module.exports = {
  state,
  emitter,
  broadcast,
  snapshot,
  setBotStatus,
  setConnectionInfo,
  setQrCode,
  setProviderConfig,
  setActiveProvider,
  addMessage,
  incrementStat,
  addLog,
};
