# Deploying Helium Studio on Hetzner Cloud (with Automatic HTTPS)

Browsers require **HTTPS** for live microphone access (`SpeechRecognition` and `MediaRecorder`). This setup uses **Docker Compose + Caddy** to automatically provision a free Let's Encrypt TLS certificate on your Hetzner VPS.

## 1. Prerequisites on Your Hetzner Server (Ubuntu/Debian)

1. Open ports **80** and **443** in your Hetzner Cloud Firewall.
2. Install Docker & Docker Compose (if not already installed):
   ```bash
   curl -fsSL https://get.docker.com | sh
   ```

## 2. Configure `.env`

Copy `.env.example` to `.env` inside the `helium-studio` directory:

```bash
cp .env.example .env
```

Set your Gemini API key and domain inside `.env`:

```env
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-helium
# Point a domain's A record to your Hetzner IP, OR use <YOUR_SERVER_IP>.sslip.io with no DNS setup:
STUDIO_DOMAIN=1.2.3.4.sslip.io
```

## 3. Launch with Automatic HTTPS

```bash
docker compose up -d --build
```

Open `https://<STUDIO_DOMAIN>` in Chrome or Edge — Caddy provisions HTTPS automatically in a few seconds, and both **Live Gemini Helium** (`gemini-helium`) and **microphone voice / hum capture** work immediately.

## Updating

```bash
git pull
docker compose up -d --build
```
