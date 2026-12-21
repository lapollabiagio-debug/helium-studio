# Helium Studio

A browser-based, real-time voice-controlled music studio powered by **React**, **Vite**, **Tone.js (Web Audio API)**, and the **Google GenAI SDK** (`@google/genai`) with **Gemini Helium** (`gemini-helium`).

## Features

- **4-Track Synthesized Tone.js Engine** (default **122 BPM**):
  - **Drums**: Kick, snare, closed/open hi-hat, perc, and shaker with switchable groove styles (`afro_house`, `disco`, `melodic_techno`, `live_drums`) and kits (`afro_perc`, `disco_vintage`, `techno_punch`, `acoustic_live`, `808`, `909`).
  - **Bassline**: Monophonic synth with live low-pass filter cutoff/resonance that follows the active chord progression.
  - **Harmony / Chords**: Polyphonic synth with switchable voice engines (`organ_leslie` with rotary + phaser, `warm_pad`, `rhodes`, `pluck`).
  - **Lead / Melody**: Monophonic synth that plays generated patterns or transcribed hummed/sung melodies.
- **Bar-Quantized Transitions**: Every command from Gemini Helium or the rack controls queues cleanly to the next bar downbeat (`@1m`) so transitions never stutter or clip.
- **Server-Side Gemini Helium Proxy**: Runs inside Vite middleware (`/api/health`, `/api/command`) reading `GEMINI_API_KEY` strictly server-side from `.env` (never bundled into client code).
- **Voice, Hum & Text Controls**: Hold-to-Talk (`Space`), Continuous Listening (`SpeechRecognition`), Hum Melody audio capture (`MediaRecorder` -> Gemini Helium multimodal audio), plus quick text command input and clickable presets.
- **Live Audio-Reactive Visualizer & JSON Stream**: Real-time Canvas FFT spectrum + oscilloscope waveform, active chord progression tracker, and live Gemini Helium structured JSON command log.

## Setup

1. Copy `.env.example` to `.env` and add your Gemini API key:
   ```bash
   cp .env.example .env
   ```
   ```env
   GEMINI_API_KEY=your_api_key_here
   GEMINI_MODEL=gemini-helium
   ```
2. Install dependencies and start the studio:
   ```bash
   npm install
   npm run dev
   ```
3. Open the local URL shown by Vite (default `http://localhost:5173`).

> If `GEMINI_API_KEY` is not yet configured, `/api/command` returns a clear `MISSING_API_KEY` error and the UI displays setup instructions alongside an optional **Demo Parser** toggle to audition the audio engine offline.
