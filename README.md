# TezJawab - WhatsApp Auto-Responder Bot

<div align="center">

⚡ **TezJawab** — Aap ka WhatsApp, hamari speed

A StartNest Product | Created by Ahmad Bin Shafi

</div>

---

## 📋 Overview

TezJawab is a cross-platform, white-label WhatsApp Auto-Responder Bot that uses AI to automatically reply to incoming WhatsApp messages. It runs on PC (Windows/Mac/Linux), Mobile (Android via Termux), and Cloud Servers (VPS).

### ✨ Features

- **Multi-Provider AI** with automatic fallback (Groq → Z.ai → Gemini → x.ai → Ollama)
- **Per-Contact Conversation Memory** (persistent, sliding window)
- **Live Website Knowledge Base** sync (fetches your website automatically)
- **Web Dashboard** with real-time updates (SSE)
- **System Tray** + auto-launch on boot (Electron desktop app)
- **Cross-Platform**: Windows, Mac, Linux, Android (Termux), Cloud (VPS)
- **100% Config-Driven** via `.env` (no hardcoded keys)
- **Production-Ready** error handling & graceful shutdown

---

## 🚀 Quick Start

### Prerequisites
- Node.js v18 or higher
- An active WhatsApp account
- At least one AI API key (Groq recommended — free)

### Installation

```bash
# 1. Clone the repository
git clone https://github.com/yourusername/tezjawab.git
cd tezjawab

# 2. Install dependencies
npm install

# 3. Configure environment
cp example.env .env
# Edit .env with your API keys and business info
nano .env

# 4. Start the bot
npm start
```

### First Run
1. Bot start hote hi terminal mein QR code aayega
2. Phone mein WhatsApp kholo
3. **Settings → Linked Devices → Link a Device**
4. QR code scan karo
5. Bot connect ho jayega! ✅

---

## ⚙️ Configuration (.env)

Sab settings `.env` file se control hoti hain. `example.env` ko `.env` mein copy karo aur fill karo:

### Required:
```env
AI_PROVIDER=groq                    # Primary AI provider
GROQ_API_KEY=your_groq_api_key      # Get from https://console.groq.com
SYSTEM_PROMPT="..."                  # Bot personality
```

### Optional (but recommended):
```env
AI_FALLBACK_PROVIDERS=zai,gemini     # Auto-fallback if primary fails
KNOWLEDGE_FILE=knowledge.txt         # Local business knowledge
KNOWLEDGE_URL=https://startnest.pk   # Live website knowledge
MEMORY_ENABLED=true                  # Per-contact conversation memory
DASHBOARD_ENABLED=true               # Web dashboard at localhost:3000
```

### Supported AI Providers:

| Provider   | `AI_PROVIDER` | API Key Variable   | Free Tier |
|------------|---------------|--------------------|-----------|
| Groq       | `groq`        | `GROQ_API_KEY`     | ✅ Yes    |
| Z.ai       | `zai`         | `ZAI_API_KEY`      | ✅ Yes    |
| Gemini     | `gemini`      | `GEMINI_API_KEY`   | ✅ Yes    |
| x.ai       | `xai`         | `XAI_API_KEY`      | ❌ Paid   |
| Ollama     | `ollama`      | *(local)*          | ✅ Local  |

---

## 📁 Project Structure

```
tezjawab/
├── bot.js              # Main entry — Baileys WhatsApp connection
├── ai.js               # Pluggable AI engine with fallback chain
├── config.js           # Environment loader & validator
├── memory.js           # Per-contact conversation memory
├── knowledge.js        # File + URL knowledge fetcher
├── server.js           # Express dashboard server
├── state.js            # Shared state for dashboard
├── public/
│   └── index.html      # Dashboard UI (dark themed, tabbed)
├── example.env         # Configuration template
├── knowledge.txt       # Business knowledge (edit this)
└── package.json
```

---

## 🖥️ Deployment Options

### Option 1: PC (Windows/Mac/Linux)

```bash
npm install
npm start
```

Open `http://localhost:3000` in your browser for the dashboard.

### Option 2: Android (Termux)

1. Install Termux + Termux:Boot from F-Droid
2. Run:
   ```bash
   termux-setup-storage
   pkg install nodejs git unzip
   unzip tezjawab.zip
   cp -r replygenie ~/replygenie
   cd ~/replygenie
   npm install
   cp example.env .env
   nano .env  # Add your API keys
   node bot.js  # Scan QR
   ```
3. Set up auto-start:
   ```bash
   mkdir -p ~/.termux/boot
   cat > ~/.termux/boot/start-tezjawab << 'EOF'
   #!/data/data/com.termux/files/usr/bin/sh
   termux-wake-lock
   cd ~/replygenie
   node bot.js
   EOF
   chmod +x ~/.termux/boot/start-tezjawab
   ```

### Option 3: Cloud VPS (Ubuntu)

```bash
# SSH into your server
ssh user@your-server-ip

# Install Node.js
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

# Install PM2
sudo npm install -g pm2

# Clone & setup
git clone https://github.com/yourusername/tezjawab.git
cd tezjawab
npm install
cp example.env .env
nano .env  # Add your API keys

# Start with PM2
pm2 start bot.js --name tezjawab
pm2 save
pm2 startup  # Follow the instructions shown

# Open dashboard port (optional)
sudo ufw allow 3000
```

Access dashboard at `http://your-server-ip:3000`

---

## 🎨 Knowledge Base Setup

Edit `knowledge.txt` with your business info:

```
=== BUSINESS OVERVIEW ===
[Your business description]

=== SERVICES ===
- [Service 1]
- [Service 2]

=== PRICING ===
[Your pricing]

=== CONTACT INFO ===
WhatsApp: [Your number]
Email: [Your email]
Website: [Your URL]

=== COMMON QUESTIONS ===
Q: [Common question]
A: [Answer]
```

You can also set `KNOWLEDGE_URL=https://yourwebsite.com` to auto-fetch live content from your website (refreshed every 6 hours by default).

---

## 🛡️ Security Notes

- **Never commit `.env`** to git (it's in `.gitignore`)
- **Never share your API keys** publicly
- **WhatsApp ban risk**: Bot uses human-like delays (1.5s) and only replies to incoming messages. Avoid bulk messaging or promotions.
- **Free API quotas**: Groq allows ~1M tokens/day. Monitor usage at https://console.groq.com

---

## 📊 Dashboard Features

Open `http://localhost:3000` to access:

- **Dashboard Tab**: Live connection status, phone number, uptime, AI provider stats, message log
- **Messages Tab**: All incoming/outgoing messages with provider tags
- **Settings Tab**: Edit API keys, knowledge base, bot behavior (no Notepad needed!)
- **About Tab**: App info and support contact

---

## ❓ Troubleshooting

### Bot reply nahi kar raha
1. Check `.env` — API key sahi hai?
2. VPN band karo (Groq VPN block karta hai)
3. Dashboard → Activity Log mein error dekho
4. Test API key: `curl https://api.groq.com/openai/v1/chat/completions -H "Authorization: Bearer YOUR_KEY"`

### QR code scan nahi ho raha
1. Terminal font size chhota karo
2. Screen brightness full karo
3. QR ko 5-7 inch door rakh ke scan karo

### "EACCES permission denied" (Termux)
Project ko home folder mein rakho (`~/replygenie`), na ke Download folder mein.

---

## 📞 Support

- **WhatsApp**: +923333197977
- **Email**: contact@startnest.pk
- **Website**: https://startnest.pk

---

## ℹ️ About

**TezJawab** v2.0.0
A StartNest Product
Created by **Ahmad Bin Shafi**
License: MIT

---

<div align="center">

⭐ If you find this useful, star the repo!

</div>
