/**
 * server.js - Local web dashboard server for ReplyGenie.
 * ReplyGenie - Created by Ahmad Bin Shafi.
 *
 * A tiny Express app that serves:
 *   GET  /                  -> dashboard UI (public/index.html)
 *   GET  /api/state         -> current bot state (JSON)
 *   GET  /api/events        -> Server-Sent Events stream for live updates
 *   POST /api/logout        -> unlink WhatsApp (wipe auth_state, force re-scan QR)
 *   POST /api/refresh-kb    -> force-refresh the website knowledge base
 *   POST /api/reset-memory  -> clear ALL conversation memory
 *
 * The dashboard lets you see live bot status, message log, AI provider
 * stats, and connection info WITHOUT having to stare at the command prompt.
 */

const express = require('express');
const path = require('path');
const { emitter, snapshot, addLog } = require('./state');
const config = require('./config');

const app = express();
const PORT = config.DASHBOARD_PORT;

// Parse JSON bodies for POST endpoints.
app.use(express.json());

// Serve static dashboard assets (index.html, etc.)
app.use(express.static(path.join(__dirname, 'public')));

// ---------------------------------------------------------------------------
// REST endpoints
// ---------------------------------------------------------------------------

/** Full current state - useful for initial load and periodic polling. */
app.get('/api/state', (req, res) => {
  res.json(snapshot());
});

/**
 * Unlink WhatsApp: calls sock.logout() via the registered handler in bot.js,
 * then wipes auth_state and exits so the user can scan a new QR.
 *
 * Used when switching numbers or decommissioning a device.
 */
app.post('/api/logout', async (req, res) => {
  // Lazy-require bot.js to avoid circular imports at module load time.
  // bot.js exports getLogoutFn once it has registered its handler.
  const bot = require('./bot');
  const fn = bot.getLogoutFn ? bot.getLogoutFn() : null;
  if (typeof fn !== 'function') {
    return res.status(503).json({ ok: false, error: 'Logout handler not ready yet. Wait for bot to finish connecting.' });
  }
  res.json({ ok: true, message: 'Logging out - bot will exit in 2 seconds. Run "npm start" again to scan a new QR.' });
  try { await fn(); } catch (err) { addLog('error', `Logout failed: ${err.message}`); }
});

/**
 * Force-refresh the website knowledge base (KNOWLEDGE_URL).
 * Useful when you've updated your website and want the bot to see new info
 * immediately instead of waiting for the next scheduled refresh.
 */
app.post('/api/refresh-kb', async (req, res) => {
  try {
    const knowledge = require('./knowledge');
    const status = await knowledge.refreshNow();
    addLog('info', `Knowledge base manually refreshed (url chars: ${status.urlChars})`);
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * Clear ALL conversation memory (every contact's history).
 * Individual contacts can also self-clear by sending "/forget".
 */
app.post('/api/reset-memory', (req, res) => {
  try {
    const memory = require('./memory');
    memory.clearAll();
    addLog('info', 'All conversation memory cleared via dashboard');
    res.json({ ok: true, message: 'All conversation memory cleared.' });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * Get app info (used by dashboard to show version + branding).
 */
app.get('/api/app-info', (req, res) => {
  res.json({
    name: 'TezJawab',
    version: '2.0.0',
    creator: 'Ahmad Bin Shafi',
    company: 'StartNest',
    isElectron: !!(process.versions && process.versions.electron),
  });
});

/**
 * Get current .env settings (for the Settings page).
 * API keys are MASKED for display security.
 */
app.get('/api/settings', (req, res) => {
  try {
    const fs = require('fs');
    const path = require('path');
    const dotenv = require('dotenv');
    const envPath = path.resolve(process.cwd(), '.env');
    if (!fs.existsSync(envPath)) {
      return res.status(404).json({ ok: false, error: '.env file not found' });
    }
    const parsed = dotenv.parse(fs.readFileSync(envPath, 'utf8'));
    const sensitiveKeys = ['ZAI_API_KEY', 'GROQ_API_KEY', 'GEMINI_API_KEY', 'XAI_API_KEY'];
    const masked = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (sensitiveKeys.includes(k) && v) {
        masked[k] = v.length > 8 ? v.slice(0, 4) + '••••' + v.slice(-4) : '••••';
        masked[`${k}_SET`] = true;
      } else {
        masked[k] = v;
      }
    }
    res.json({ ok: true, settings: masked });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * Update .env settings from the Settings page.
 * Masked values (with ••••) are preserved (existing key kept).
 */
app.post('/api/settings', (req, res) => {
  try {
    const fs = require('fs');
    const path = require('path');
    const dotenv = require('dotenv');
    const envPath = path.resolve(process.cwd(), '.env');
    if (!fs.existsSync(envPath)) {
      return res.status(404).json({ ok: false, error: '.env file not found' });
    }
    const newSettings = req.body?.settings || {};
    const raw = fs.readFileSync(envPath, 'utf8');
    const existing = dotenv.parse(raw);
    const lines = raw.split(/\r?\n/);
    const sensitiveKeys = ['ZAI_API_KEY', 'GROQ_API_KEY', 'GEMINI_API_KEY', 'XAI_API_KEY'];
    const seen = new Set();
    const out = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) { out.push(line); continue; }
      const eqIndex = trimmed.indexOf('=');
      if (eqIndex === -1) { out.push(line); continue; }
      const key = trimmed.slice(0, eqIndex).trim();
      if (key in newSettings) {
        let value = String(newSettings[key]);
        if (sensitiveKeys.includes(key) && value.includes('••••')) {
          value = existing[key] || '';
        }
        if (value.includes(' ') && !value.startsWith('"')) {
          out.push(`${key}="${value}"`);
        } else {
          out.push(`${key}=${value}`);
        }
        seen.add(key);
      } else {
        out.push(line);
      }
    }
    const newKeys = Object.keys(newSettings).filter((k) => !seen.has(k));
    if (newKeys.length > 0) {
      out.push('');
      out.push('# Added by TezJawab settings panel');
      for (const key of newKeys) {
        let value = String(newSettings[key]);
        if (sensitiveKeys.includes(key) && value.includes('••••')) {
          value = existing[key] || '';
        }
        if (value.includes(' ')) {
          out.push(`${key}="${value}"`);
        } else {
          out.push(`${key}=${value}`);
        }
      }
    }
    fs.writeFileSync(envPath, out.join('\n'), 'utf8');
    addLog('info', 'Settings updated via dashboard. Restart bot to apply changes.');
    res.json({ ok: true, message: 'Settings saved. Restart the bot to apply changes.' });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * Restart the bot process (used after settings change).
 * Only works inside Electron (where bot-manager is available).
 * In standalone mode, returns 503 with a "please restart manually" message.
 */
app.post('/api/restart', (req, res) => {
  // In Electron, this triggers bot-manager.restart()
  // In standalone, we just signal the user to restart
  if (process.versions && process.versions.electron) {
    addLog('info', 'Bot restart requested via dashboard');
    // Trigger via main process IPC - we'll emit on a global event
    if (global.botManager) {
      global.botManager.restart();
      res.json({ ok: true, message: 'Bot is restarting...' });
    } else {
      res.status(503).json({ ok: false, error: 'Bot manager not available' });
    }
  } else {
    res.json({ ok: false, message: 'Standalone mode: please restart manually (Ctrl+C and npm start)' });
  }
});

/**
 * Server-Sent Events endpoint for live updates.
 * The browser opens an EventSource on this URL and receives a "update"
 * event every time the bot mutates shared state.
 */
app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // disable proxy buffering
  res.flushHeaders();

  // Send a hello comment so the client knows the stream is alive.
  res.write(': connected\n\n');

  // Initial snapshot so the client doesn't have to poll /api/state separately.
  res.write(`data: ${JSON.stringify(snapshot())}\n\n`);

  const sendUpdate = (data) => {
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  emitter.on('update', sendUpdate);

  // Heartbeat every 25s to keep the connection alive through proxies.
  const heartbeat = setInterval(() => {
    res.write(': heartbeat\n\n');
  }, 25000);

  // Cleanup when the client disconnects.
  req.on('close', () => {
    emitter.off('update', sendUpdate);
    clearInterval(heartbeat);
  });
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

function startServer() {
  return new Promise((resolve) => {
    const server = app.listen(PORT, () => {
      console.log('---------------------------------------------------');
      console.log(`[ReplyGenie] Dashboard running at: http://localhost:${PORT}`);
      console.log('[ReplyGenie] Open this URL in your browser to view live status.');
      console.log('---------------------------------------------------');
      resolve(server);
    });
  });
}

module.exports = { startServer, app };
