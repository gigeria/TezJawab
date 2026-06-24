// ============================================================
// ReplyGenie - WhatsApp Auto-Responder Bot
// ReplyGenie - Created by Ahmad Bin Shafi
// ============================================================
//
// Main entry point.
//
// Responsibilities:
//   1. Initialise Baileys WhatsApp Web socket with persistent auth state.
//   2. Print the QR code in the terminal for the first-time pairing.
//   3. Listen for new incoming messages (messages.upsert, type="notify").
//   4. Filter out: own messages, status broadcasts, empty messages,
//      and (optionally) groups / non-mentioned group messages.
//   5. Forward the message text to ai.js -> get a reply -> send it back.
//   6. Auto-reconnect if the connection drops (unless logged out).
//
// The bot is 100% config-driven. All behaviour is controlled via .env.
// See example.env for the full list of options.
// ============================================================

const fs = require('fs');
const path = require('path');
const pino = require('pino');
const qrcode = require('qrcode-terminal');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} = require('@whiskeysockets/baileys');

const config = require('./config');
const { generateReply, getLastActiveProvider, getProviderChain } = require('./ai');
const knowledge = require('./knowledge');
const memory = require('./memory');
const state = require('./state');

// Expose logout to the dashboard server (server.js calls this on /api/logout).
let logoutFn = null;
function setLogoutFn(fn) { logoutFn = fn; }
function getLogoutFn() { return logoutFn; }

// ---------------------------------------------------------------------------
// In-memory state
// ---------------------------------------------------------------------------

/**
 * Set of recently-processed message ids, used to avoid double-replying
 * to the same message if Baileys re-emits it.
 * Bounded to MAX_PROCESSED_CACHE to avoid unbounded memory growth.
 */
const processedMessageIds = new Set();
const MAX_PROCESSED_CACHE = 1000;

/**
 * Per-Jid conversation lock. Prevents overlapping AI requests for the
 * same contact (e.g. if they send 3 messages in quick succession, we
 * process them sequentially rather than firing 3 parallel API calls).
 */
const userLocks = new Map();

// Reference to the active socket; set in startBot().
let sock = null;

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Track a processed message id, evicting the oldest entry when the cache is full. */
function trackProcessed(id) {
  processedMessageIds.add(id);
  if (processedMessageIds.size > MAX_PROCESSED_CACHE) {
    const first = processedMessageIds.values().next().value;
    processedMessageIds.delete(first);
  }
}

/**
 * Extract textual content from a Baileys message object.
 * Handles plain text, extended text (replies), and captions on media.
 * Returns '' for messages with no textual content (pure images, audio, etc.).
 */
function extractText(msg) {
  if (!msg?.message) return '';
  return (
    msg.message.conversation ||
    msg.message.extendedTextMessage?.text ||
    msg.message.imageMessage?.caption ||
    msg.message.videoMessage?.caption ||
    ''
  ).trim();
}

// ---------------------------------------------------------------------------
// Message filtering
// ---------------------------------------------------------------------------

/**
 * Decide whether the bot should reply to a given incoming message.
 *
 * Rules:
 *   - NEVER reply to our own outgoing messages (msg.key.fromMe).
 *   - NEVER reply to status@broadcast.
 *   - Skip messages with no text content.
 *   - In groups: if REPLY_ONLY_GROUP_MENTIONS is true, only reply when
 *     the bot is explicitly @mentioned.
 *   - If REPLY_ONLY_PRIVATE_CHATS is true, skip groups entirely.
 */
function shouldReply(msg) {
  // 1. Don't reply to our own messages.
  if (msg.key.fromMe) return false;

  // 2. Don't reply to status broadcasts.
  if (msg.key.remoteJid === 'status@broadcast') return false;

  // 3. Need some text to work with.
  const text = extractText(msg);
  if (!text) return false;

  const jid = msg.key.remoteJid || '';
  const isGroup = jid.endsWith('@g.us');

  // 4. If configured to ignore groups entirely, bail out.
  if (isGroup && config.REPLY_ONLY_PRIVATE_CHATS) return false;

  // 5. In groups, optionally require an explicit @mention of the bot.
  if (isGroup && config.REPLY_ONLY_GROUP_MENTIONS) {
    const mentionedJids =
      msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
    const botJid = sock?.user?.id;
    if (!botJid || !mentionedJids.includes(botJid)) {
      return false;
    }
  }

  return true;
}

// ---------------------------------------------------------------------------
// Message handling
// ---------------------------------------------------------------------------

/**
 * Process a single incoming message: validate -> call AI -> send reply.
 *
 * Wrapped in a per-Jid lock so we never send two replies in parallel to
 * the same contact.
 */
async function handleMessage(msg) {
  const jid = msg.key.remoteJid;
  const messageId = msg.key.id;

  // Final guard: should we reply at all?
  if (!shouldReply(msg)) return;

  // De-dupe: skip if we already processed this exact message id.
  if (processedMessageIds.has(messageId)) return;
  trackProcessed(messageId);

  const userMessage = extractText(msg);
  if (!userMessage) return;

  const senderLabel = msg.pushName || jid;
  const preview = userMessage.length > 80 ? userMessage.slice(0, 80) + '...' : userMessage;
  console.log(`[ReplyGenie] << ${senderLabel}: ${preview}`);

  // Record incoming message in dashboard state.
  state.incrementStat('messagesReceived');
  state.addMessage({
    sender: senderLabel,
    jid,
    direction: 'in',
    text: userMessage,
    status: 'received',
  });
  state.addLog('info', `Message from ${senderLabel}: ${preview}`);

  // Built-in commands (work even if AI is down).
  if (userMessage.trim().toLowerCase() === '/forget') {
    memory.clearHistory(jid);
    await sock.sendMessage(jid, { text: 'Done - I have cleared our conversation history. Fresh start!' });
    state.addLog('info', `Cleared memory for ${senderLabel} (via /forget command)`);
    return;
  }

  // Per-contact lock: if we're already replying to this contact, drop the
  // new message instead of stacking up parallel requests.
  if (userLocks.has(jid)) {
    console.log(`[ReplyGenie] Skipping (already replying to ${jid})`);
    return;
  }

  userLocks.set(jid, true);
  try {
    // Show "typing..." indicator while the AI is thinking.
    if (config.SEND_TYPING_INDICATOR && sock?.sendPresenceUpdate) {
      try {
        await sock.sendPresenceUpdate('composing', jid);
      } catch (_) {
        // Non-critical - ignore.
      }
    }

    // Optional human-like delay before sending the reply.
    if (config.RESPONSE_DELAY_MS > 0) {
      await sleep(config.RESPONSE_DELAY_MS);
    }

    // Save the user's message in conversation memory BEFORE generating the
    // reply, so the AI sees it as part of the conversation.
    memory.addMessage(jid, 'user', userMessage);

    // Build the full message array (history + new message) for the AI.
    const messages = memory.buildMessages(userMessage, jid);

    const reply = await generateReply(messages);
    const activeProvider = getLastActiveProvider();
    const usedFallback = activeProvider && activeProvider !== config.AI_PROVIDER;

    if (!reply) {
      console.log('[ReplyGenie] AI returned an empty reply - not sending anything.');
      state.addLog('warn', `AI returned empty reply for ${senderLabel}`);
      return;
    }

    await sock.sendMessage(jid, { text: reply });

    // Save the assistant's reply in conversation memory.
    memory.addMessage(jid, 'assistant', reply);

    const replyPreview = reply.length > 80 ? reply.slice(0, 80) + '...' : reply;
    console.log(`[ReplyGenie] >> ${senderLabel}: ${replyPreview}`);

    // Update dashboard state.
    state.incrementStat('messagesReplied');
    if (usedFallback) state.incrementStat('fallbacksUsed');
    state.setActiveProvider(activeProvider);
    state.addMessage({
      sender: senderLabel,
      jid,
      direction: 'out',
      text: reply,
      provider: activeProvider,
      status: 'sent',
    });
    state.addLog('info', `Reply sent to ${senderLabel} via ${activeProvider}${usedFallback ? ' (fallback)' : ''}`);

    // Stop the typing indicator.
    if (config.SEND_TYPING_INDICATOR && sock?.sendPresenceUpdate) {
      try { await sock.sendPresenceUpdate('paused', jid); } catch (_) {}
    }
  } catch (err) {
    console.error(`[ReplyGenie] Failed to reply to ${jid}: ${err.message}`);
    state.incrementStat('messagesFailed');
    state.addMessage({
      sender: senderLabel,
      jid,
      direction: 'error',
      text: err.message,
      status: 'failed',
    });
    state.addLog('error', `Failed to reply to ${senderLabel}: ${err.message}`);

    // Send a graceful fallback so the contact isn't left on read.
    try {
      await sock.sendMessage(jid, {
        text: "Sorry, I couldn't generate a response right now. Please try again in a moment.",
      });
    } catch (_) {
      // If even the fallback fails (e.g. socket dropped), there's nothing
      // more we can do; the error has already been logged.
    }

    if (config.SEND_TYPING_INDICATOR && sock?.sendPresenceUpdate) {
      try { await sock.sendPresenceUpdate('paused', jid); } catch (_) {}
    }
  } finally {
    userLocks.delete(jid);
  }
}

// ---------------------------------------------------------------------------
// WhatsApp connection lifecycle
// ---------------------------------------------------------------------------

/**
 * Initialise the Baileys WhatsApp socket and wire up all event handlers.
 *
 * Auth state is persisted in ./auth_state so the QR only needs to be
 * scanned once per device. Subsequent starts skip the QR entirely.
 */
async function startBot() {
  console.log('=================================================');
  console.log('  ReplyGenie - WhatsApp Auto-Responder Bot');
  console.log('  Created by Ahmad Bin Shafi');
  console.log('=================================================');
  console.log(`[ReplyGenie] AI Provider: ${config.AI_PROVIDER}`);
  if (config.AI_FALLBACK_PROVIDERS.length > 0) {
    console.log(`[ReplyGenie] Fallback chain: ${config.AI_FALLBACK_PROVIDERS.join(' -> ')}`);
  } else {
    console.log('[ReplyGenie] Fallback chain: (none - primary only)');
  }
  console.log(`[ReplyGenie] Memory enabled: ${config.MEMORY_ENABLED} (max ${config.MEMORY_MAX_MESSAGES} msgs/contact, persist=${config.MEMORY_PERSIST})`);
  console.log(`[ReplyGenie] Knowledge file: ${config.KNOWLEDGE_FILE || '(none)'}`);
  console.log(`[ReplyGenie] Knowledge URL:  ${config.KNOWLEDGE_URL || '(none)'}`);
  console.log(`[ReplyGenie] Typing indicator: ${config.SEND_TYPING_INDICATOR}`);
  console.log(`[ReplyGenie] Reply only private chats: ${config.REPLY_ONLY_PRIVATE_CHATS}`);
  console.log(`[ReplyGenie] Reply only group mentions: ${config.REPLY_ONLY_GROUP_MENTIONS}`);

  // Initialise dashboard state with provider config so the UI shows it immediately.
  state.setProviderConfig(config.AI_PROVIDER, config.AI_FALLBACK_PROVIDERS);
  state.setBotStatus('connecting', 'Connecting to WhatsApp...');
  state.addLog('info', `Bot starting. Primary: ${config.AI_PROVIDER}, fallbacks: ${config.AI_FALLBACK_PROVIDERS.join(', ') || 'none'}`);

  // 0a. Load knowledge base (file + URL).
  try {
    await knowledge.init();
    const kbStatus = knowledge.getStatus();
    state.addLog('info', `Knowledge loaded: file=${kbStatus.fileChars} chars, url=${kbStatus.urlChars} chars`);
  } catch (err) {
    console.error('[ReplyGenie] Knowledge init failed (non-fatal):', err.message);
    state.addLog('warn', `Knowledge init failed: ${err.message}`);
  }

  // 0b. Start the web dashboard (in parallel with WhatsApp connection).
  if (config.DASHBOARD_ENABLED) {
    try {
      const { startServer } = require('./server');
      startServer();
    } catch (err) {
      console.error('[ReplyGenie] Failed to start dashboard:', err.message);
      console.error('[ReplyGenie] Bot will continue without the dashboard.');
    }
  } else {
    console.log('[ReplyGenie] Dashboard disabled (DASHBOARD_ENABLED=false).');
  }

  // 1. Set up persistent auth state directory.
  const authDir = path.resolve(process.cwd(), 'auth_state');
  if (!fs.existsSync(authDir)) {
    fs.mkdirSync(authDir, { recursive: true });
  }

  const { state: authState, saveCreds } = await useMultiFileAuthState(authDir);

  // 2. Use the latest Baileys version (recommended by the library).
  const { version, isLatest } = await fetchLatestBaileysVersion();
  console.log(`[ReplyGenie] Baileys version: ${version.join('.')} (latest: ${isLatest})`);

  // 3. Create the socket.
  sock = makeWASocket({
    version,
    auth: authState,
    // We print the QR ourselves (more reliable cross-platform than Baileys' built-in).
    printQRInTerminal: false,
    // Keep logs quiet - Baileys' default logger is extremely chatty.
    logger: pino({ level: 'silent' }),
    // Mark the bot offline so contacts see "last seen" rather than "online".
    markOnlineOnConnect: false,
    // Identify the browser pair so it shows up nicely in WhatsApp's Linked Devices.
    browser: ['ReplyGenie', 'Chrome', '1.2.0'],
    // Skip status broadcasts entirely.
    shouldIgnoreJid: (jid) => jid === 'status@broadcast',
  });

  // 3b. Register the logout function so server.js can trigger it via /api/logout.
  setLogoutFn(async () => {
    try {
      state.addLog('info', 'Logout requested - unlinking WhatsApp...');
      await sock.logout();
    } catch (err) {
      // Even if logout throws, we still wipe the auth dir to force a fresh QR.
      console.error('[ReplyGenie] Logout error:', err.message);
    }
    try {
      fs.rmSync(authDir, { recursive: true, force: true });
    } catch (_) {}
    state.setBotStatus('disconnected', 'Logged out. Restart the bot to scan a new QR.');
    state.setConnectionInfo('');
    state.addLog('info', 'Auth state wiped. Bot will exit in 2s for restart.');
    setTimeout(() => process.exit(0), 2000);
  });

  // 4. Connection lifecycle handler (QR, open, close/reconnect).
  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    // --- QR code ---
    if (qr) {
      console.log('\n[ReplyGenie] Scan this QR code with your WhatsApp:');
      console.log('[ReplyGenie]   (WhatsApp > Settings > Linked Devices > Link a Device)\n');
      qrcode.generate(qr, { small: true });
      // Also broadcast the QR string to the dashboard so it can render it
      // as a scannable image (no need to look at the terminal).
      state.setQrCode(qr);
      state.setBotStatus('connecting', 'Scan the QR code below to pair your WhatsApp');
      state.addLog('info', 'QR code generated - scan it with your phone');
    }

    // --- Connected ---
    if (connection === 'open') {
      const phone = sock.user?.id || 'unknown';
      console.log('\n[ReplyGenie] WhatsApp connection established successfully.');
      console.log(`[ReplyGenie] Logged in as: ${phone}\n`);
      state.setConnectionInfo(phone);
      state.setBotStatus('connected', 'Bot is live and listening for messages');
      state.addLog('info', `WhatsApp connected as ${phone}`);
    }

    // --- Connecting ---
    if (connection === 'connecting') {
      state.setBotStatus('connecting', 'Establishing connection...');
    }

    // --- Disconnected ---
    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const reason = DisconnectReason[statusCode] || 'UNKNOWN';

      console.log(`[ReplyGenie] Connection closed. Code: ${statusCode} (${reason})`);
      state.setBotStatus('disconnected', `Connection closed: ${reason} (code ${statusCode})`);
      state.addLog('warn', `Connection closed: ${reason} (code ${statusCode})`);

      // loggedOut / 410 / 401 mean the session is dead - we should NOT
      // reconnect automatically; instead wipe auth_state so a fresh QR
      // can be generated on the next start.
      const shouldReconnect =
        statusCode !== DisconnectReason.loggedOut &&
        statusCode !== 410 &&
        statusCode !== 401;

      if (shouldReconnect) {
        console.log('[ReplyGenie] Reconnecting in 3 seconds...');
        state.addLog('info', 'Reconnecting in 3 seconds...');
        setTimeout(() => startBot(), 3000);
      } else {
        console.error('[ReplyGenie] Session was logged out or is unauthorized.');
        console.error('[ReplyGenie] Wiping auth_state so a fresh QR can be generated...');
        state.setBotStatus('error', 'Session logged out. Wiping auth_state for fresh QR.');
        state.addLog('error', 'Session logged out - wiping auth_state');
        try {
          fs.rmSync(authDir, { recursive: true, force: true });
        } catch (_) {
          // Ignore cleanup errors.
        }
        process.exit(1);
      }
    }
  });

  // 5. Persist credentials whenever they change (so the QR is only needed once).
  sock.ev.on('creds.update', saveCreds);

  // 6. Incoming messages handler.
  //
  //    IMPORTANT: type === 'notify' means a brand-new live message.
  //    When the bot first starts, Baileys replays recent history with
  //    type === 'append' - we explicitly skip those to avoid replying
  //    to old messages the user may have already seen.
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      try {
        await handleMessage(msg);
      } catch (err) {
        console.error('[ReplyGenie] Unhandled error in handleMessage:', err.message);
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Graceful shutdown
// ---------------------------------------------------------------------------

function shutdown(signal) {
  console.log(`\n[ReplyGenie] Received ${signal}. Shutting down gracefully...`);
  if (sock) {
    try {
      sock.end(new Error('Shutdown'));
    } catch (_) {
      // Already closed.
    }
  }
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// Catch-all error handlers - log and keep running rather than crash.
process.on('uncaughtException', (err) => {
  console.error('[ReplyGenie] Uncaught exception:', err?.stack || err?.message || err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[ReplyGenie] Unhandled promise rejection:', reason?.stack || reason?.message || reason);
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

// Exported so server.js can call getLogoutFn() when the dashboard "Logout"
// button is clicked. We attach this BEFORE startBot() runs so the export
// exists by the time the dashboard server boots.
module.exports = { getLogoutFn, setLogoutFn };

startBot().catch((err) => {
  console.error('[ReplyGenie] Fatal startup error:', err);
  process.exit(1);
});
