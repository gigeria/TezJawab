#!/bin/bash
# ============================================================
# TezJawab - Cloud Deployment Script
# Created by Ahmad Bin Shafi
# ============================================================
# Ye script server pe TezJawab ko deploy karti hai.
# Usage: bash deploy.sh
# ------------------------------------------------------------

set -e

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

echo -e "${GREEN}===================================================${NC}"
echo -e "${GREEN}  TezJawab - Cloud Deployment Script${NC}"
echo -e "${GREEN}  A StartNest Product${NC}"
echo -e "${GREEN}===================================================${NC}"
echo

# Check if running on Ubuntu/Debian
if [ ! -f "/etc/os-release" ]; then
    echo -e "${RED}[ERROR] This script is for Ubuntu/Debian servers only.${NC}"
    exit 1
fi

# Step 1: Update system
echo -e "${YELLOW}[1/6] Updating system packages...${NC}"
sudo apt update && sudo apt upgrade -y
sudo apt install -y curl git unzip

# Step 2: Install Node.js 20 LTS
echo -e "${YELLOW}[2/6] Installing Node.js 20 LTS...${NC}"
if ! command -v node &> /dev/null; then
    curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
    sudo apt install -y nodejs
fi
echo "  Node.js version: $(node --version)"
echo "  npm version: $(npm --version)"

# Step 3: Install PM2
echo -e "${YELLOW}[3/6] Installing PM2...${NC}"
if ! command -v pm2 &> /dev/null; then
    sudo npm install -g pm2
fi
echo "  PM2 version: $(pm2 --version)"

# Step 4: Clone or update TezJawab
echo -e "${YELLOW}[4/6] Setting up TezJawab...${NC}"
if [ -d "~/tezjawab" ]; then
    echo "  TezJawab already exists. Updating..."
    cd ~/tezjawab
    git pull
else
    read -p "  Enter GitHub repo URL (or press Enter to skip): " REPO_URL
    if [ -n "$REPO_URL" ]; then
        git clone "$REPO_URL" ~/tezjawab
    else
        echo "  No repo URL provided. Please upload files manually."
        echo "  Expected location: ~/tezjawab/"
        exit 1
    fi
fi

cd ~/tezjawab

# Step 5: Install dependencies
echo -e "${YELLOW}[5/6] Installing dependencies...${NC}"
npm install --production

# Step 6: Setup .env
echo -e "${YELLOW}[6/6] Setting up .env file...${NC}"
if [ ! -f ".env" ]; then
    cp example.env .env
    echo -e "${YELLOW}  .env file created. Please edit it with your API keys:${NC}"
    echo "    nano ~/tezjawab/.env"
    echo
    echo -e "${YELLOW}  After editing, start the bot:${NC}"
    echo "    pm2 start bot.js --name tezjawab"
    echo "    pm2 logs tezjawab  # To see QR code"
    echo "    pm2 save"
    echo "    pm2 startup  # Follow instructions"
else
    echo "  .env already exists. Skipping."
    echo
    echo -e "${GREEN}  Starting bot with PM2...${NC}"
    pm2 start bot.js --name tezjawab || pm2 restart tezjawab
    pm2 save
    
    echo
    echo -e "${GREEN}===================================================${NC}"
    echo -e "${GREEN}  Deployment Complete!${NC}"
    echo -e "${GREEN}===================================================${NC}"
    echo
    echo "Bot status:"
    pm2 status tezjawab
    echo
    echo -e "${YELLOW}To see QR code for WhatsApp linking:${NC}"
    echo "  pm2 logs tezjawab"
    echo
    echo -e "${YELLOW}To open dashboard port (optional):${NC}"
    echo "  sudo ufw allow 3000"
    echo "  Dashboard: http://$(curl -s ifconfig.me):3000"
    echo
    echo -e "${YELLOW}To setup auto-start on server reboot:${NC}"
    echo "  pm2 startup"
    echo "  pm2 save"
fi
