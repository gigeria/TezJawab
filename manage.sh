#!/bin/bash
# ============================================================
# TezJawab - Server Management Script
# Created by Ahmad Bin Shafi
# ============================================================
# Common commands for managing the bot on server
# ------------------------------------------------------------

case "$1" in
    start)
        pm2 start bot.js --name tezjawab
        echo "Bot started."
        ;;
    stop)
        pm2 stop tezjawab
        echo "Bot stopped."
        ;;
    restart)
        pm2 restart tezjawab
        echo "Bot restarted."
        ;;
    status)
        pm2 status tezjawab
        ;;
    logs)
        pm2 logs tezjawab
        ;;
    qr)
        echo "Showing recent logs for QR code..."
        pm2 logs tezjawab --lines 50
        ;;
    logout)
        echo "Stopping bot and clearing auth_state..."
        pm2 stop tezjawab
        rm -rf auth_state
        echo "Auth state cleared. Start bot to scan new QR:"
        echo "  ./manage.sh start"
        echo "  ./manage.sh logs  # To see QR"
        ;;
    update)
        echo "Pulling latest code from git..."
        git pull
        echo "Installing dependencies..."
        npm install --production
        echo "Restarting bot..."
        pm2 restart tezjawab
        echo "Update complete!"
        ;;
    open-port)
        sudo ufw allow 3000
        echo "Port 3000 opened. Dashboard: http://$(curl -s ifconfig.me):3000"
        ;;
    close-port)
        sudo ufw deny 3000
        echo "Port 3000 closed."
        ;;
    *)
        echo "TezJawab Management Script"
        echo "Usage: ./manage.sh [command]"
        echo
        echo "Commands:"
        echo "  start       - Start the bot"
        echo "  stop        - Stop the bot"
        echo "  restart     - Restart the bot"
        echo "  status      - Show bot status"
        echo "  logs        - Show live logs"
        echo "  qr          - Show recent logs (for QR code)"
        echo "  logout      - Clear WhatsApp session (force re-scan)"
        echo "  update      - Pull latest code + restart"
        echo "  open-port   - Open port 3000 for dashboard access"
        echo "  close-port  - Close port 3000"
        ;;
esac
