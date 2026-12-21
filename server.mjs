import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_DIR = path.join(__dirname, 'dist');
const DEFAULT_MODEL = 'gemini-helium';

dotenv.config({ path: path.join(__dirname, '.env') });

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

const SYSTEM_INSTRUCTION = `You are the live musical director and real-time DAW command compiler for Helium Studio, a browser-based 4-track synthesizer studio (Drums, Bassline, Harmony, Lead).

Translate the musician's spoken instruction, text prompt, or hummed/sung audio clip into a precise array of typed studio actions. Every action you emit is quantized to the next bar boundary.

Supported action types and exact parameter semantics:
1. "compose.set_style"
   - params.style: one of "afro_house" | "disco" | "melodic_techno" | "live_drums"
2. "compose.set_bpm"
   - params.bpm: number between 60 and 180
3. "compose.set_progression"
   - params.chords: array of 2 to 8 standard chord symbols, e.g. ["Dm7", "G7", "Cmaj7", "A7"]
4. "compose.generate_bassline"
   - params.pattern: descriptive pattern name, e.g. "syncopated_root_fifth", "octave_disco", "rolling_16ths", "pocket_funk"
   - params.vibe: one of "afro_bounce" | "disco_octave" | "rolling_techno" | "live_groove" | "syncopated" | "sub_pulse"
5. "compose.generate_harmony"
   - params.voicings: one of "house_7th" | "jazz_extended" | "open_triad" | "tight_stab"
   - params.rhythm: one of "afro_chords" | "disco_chop" | "pad_sustain" | "organ_comp" | "offbeat_stab" | "arpeggio"
6. "voice_engine"
   - params.track: one of "drums" | "bass" | "harmony" | "lead"
   - params.preset:
     • For harmony: "organ_leslie" | "warm_pad" | "rhodes" | "pluck"
     • For bass: "analog_sub" | "acid_303" | "disco_finger" | "reese_warm"
     • For lead: "analog_lead" | "bell_synth" | "flute_synth" | "acid_lead" | "organ_lead"
     • For drums: "afro_perc" | "disco_vintage" | "techno_punch" | "acoustic_live" | "808" | "909"
   - params.effects: array of effect tags such as ["leslie", "phaser", "reverb", "chorus", "delay", "warm_saturation"]
7. "drums.set_kit"
   - params.kit: one of "afro_perc" | "disco_vintage" | "techno_punch" | "acoustic_live" | "808" | "909"
8. "transcribe_melody"
   - params.notes: array of { note: string, beat: number, duration: string, velocity?: number }
9. "tracks.add"
   - Adds a new synthesized track channel harmonized to the active chords
   - params.name: e.g. "Funk Guitar", "Arpeggiator", "Warm Strings", "Brass Stabs", "Percussion", "Counter Lead", "Vocal Choir"
   - params.instrument: one of "arpeggiator" | "strings_pad" | "funk_guitar" | "brass_stabs" | "percussion" | "counter_melody" | "vocal_choir"
   - params.pattern: optional one of "arp_up" | "arp_down" | "arp_bounce" | "sustain_swell" | "funk_16th" | "offbeat_stabs" | "poly_perc" | "melodic_counter" | "choir_swell" | "vocal_chops"
   - params.effects: optional array of effect tags
   - params.volumeDb: optional number
10. "tracks.remove"
   - params.target: custom/vocal track id, name, instrument keyword, or "all"
11. "tracks.set_mixer"
   - params.track: core track ("drums" | "bass" | "harmony" | "lead") or custom/vocal track name
   - params.muted: optional boolean, params.solo: optional boolean, params.volumeDb: optional number
12. "vocals.generate_drop"
   - Synthesizes an AI house vocal drop / spoken phrase via Gemini TTS and loops it on a dedicated vocal track
   - params.text: exact short vocal phrase (2-10 words)
   - params.name: optional track name
   - params.style: optional delivery style
   - params.voice: optional one of "Kore" | "Aoede" | "Puck" | "Fenrir" | "Charon" | "Zephyr"
   - params.bars: optional 2 or 4 (default 4)
   - params.pitchSemitones: optional number (-12 to 12)

Only output valid JSON matching the schema.`;

const ACTION_RESPONSE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    transcript: { type: 'string' },
    actions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            enum: [
              'compose.set_style',
              'compose.set_bpm',
              'compose.set_progression',
              'compose.generate_bassline',
              'compose.generate_harmony',
              'voice_engine',
              'drums.set_kit',
              'transcribe_melody',
              'tracks.add',
              'tracks.remove',
              'tracks.set_mixer',
              'vocals.generate_drop',
            ],
          },
          params: {
            type: 'object',
            properties: {
              style: { type: 'string' },
              bpm: { type: 'number' },
              chords: { type: 'array', items: { type: 'string' } },
              pattern: { type: 'string' },
              vibe: { type: 'string' },
              voicings: { type: 'string' },
              rhythm: { type: 'string' },
              track: { type: 'string' },
              preset: { type: 'string' },
              effects: { type: 'array', items: { type: 'string' } },
              kit: { type: 'string' },
              name: { type: 'string' },
              instrument: {
                type: 'string',
                enum: [
                  'arpeggiator',
                  'strings_pad',
                  'funk_guitar',
                  'brass_stabs',
                  'percussion',
                  'counter_melody',
                  'vocal_choir',
                ],
              },
              target: { type: 'string' },
              muted: { type: 'boolean' },
              solo: { type: 'boolean' },
              volumeDb: { type: 'number' },
              text: { type: 'string' },
              voice: { type: 'string' },
              bars: { type: 'number' },
              pitchSemitones: { type: 'number' },
              notes: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    note: { type: 'string' },
                    beat: { type: 'number' },
                    duration: { type: 'string' },
                    velocity: { type: 'number' },
                  },
                  required: ['note', 'beat', 'duration'],
                },
              },
            },
          },
        },
        required: ['type', 'params'],
      },
    },
  },
  required: ['summary', 'actions'],
};

function sanitizeActions(rawActions) {
  if (!Array.isArray(rawActions)) return [];
  const clean = [];
  for (const item of rawActions) {
    if (!item || typeof item.type !== 'string') continue;
    const p = item.params && typeof item.params === 'object' ? item.params : {};
    switch (item.type) {
      case 'compose.set_style':
        if (typeof p.style === 'string') clean.push({ type: item.type, params: { style: p.style } });
        break;
      case 'compose.set_bpm':
        if (typeof p.bpm === 'number' && Number.isFinite(p.bpm)) {
          clean.push({ type: item.type, params: { bpm: Math.max(60, Math.min(180, Math.round(p.bpm))) } });
        }
        break;
      case 'compose.set_progression':
        if (Array.isArray(p.chords) && p.chords.length > 0) {
          clean.push({ type: item.type, params: { chords: p.chords.map((c) => String(c).trim()).filter(Boolean) } });
        }
        break;
      case 'compose.generate_bassline':
        clean.push({
          type: item.type,
          params: {
            pattern: typeof p.pattern === 'string' ? p.pattern : 'syncopated_root_fifth',
            vibe: typeof p.vibe === 'string' ? p.vibe : 'afro_bounce',
          },
        });
        break;
      case 'compose.generate_harmony':
        clean.push({
          type: item.type,
          params: {
            voicings: typeof p.voicings === 'string' ? p.voicings : 'house_7th',
            rhythm: typeof p.rhythm === 'string' ? p.rhythm : 'afro_chords',
          },
        });
        break;
      case 'voice_engine':
        if (typeof p.track === 'string' && typeof p.preset === 'string') {
          clean.push({
            type: item.type,
            params: {
              track: p.track,
              preset: p.preset,
              effects: Array.isArray(p.effects) ? p.effects.map(String) : [],
            },
          });
        }
        break;
      case 'drums.set_kit':
        if (typeof p.kit === 'string') clean.push({ type: item.type, params: { kit: p.kit } });
        break;
      case 'transcribe_melody':
        if (Array.isArray(p.notes) && p.notes.length > 0) {
          clean.push({
            type: item.type,
            params: {
              notes: p.notes
                .filter((n) => n && typeof n === 'object')
                .map((n) => ({
                  note: String(n.note ?? 'C5'),
                  beat: Number(n.beat ?? 0),
                  duration: String(n.duration ?? '8n'),
                  ...(typeof n.velocity === 'number' ? { velocity: n.velocity } : {}),
                })),
            },
          });
        }
        break;
      case 'tracks.add':
        if (typeof p.instrument === 'string' || typeof p.name === 'string') {
          clean.push({
            type: item.type,
            params: {
              name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : String(p.instrument || 'New Track'),
              instrument: typeof p.instrument === 'string' ? p.instrument : 'arpeggiator',
              ...(typeof p.pattern === 'string' ? { pattern: p.pattern } : {}),
              ...(Array.isArray(p.effects) ? { effects: p.effects.map(String) } : {}),
              ...(typeof p.volumeDb === 'number' && Number.isFinite(p.volumeDb) ? { volumeDb: p.volumeDb } : {}),
            },
          });
        }
        break;
      case 'tracks.remove':
        if (typeof p.target === 'string' && p.target.trim()) {
          clean.push({ type: item.type, params: { target: p.target.trim() } });
        }
        break;
      case 'tracks.set_mixer':
        if (typeof p.track === 'string' && p.track.trim()) {
          clean.push({
            type: item.type,
            params: {
              track: p.track.trim(),
              ...(typeof p.muted === 'boolean' ? { muted: p.muted } : {}),
              ...(typeof p.solo === 'boolean' ? { solo: p.solo } : {}),
              ...(typeof p.volumeDb === 'number' && Number.isFinite(p.volumeDb) ? { volumeDb: p.volumeDb } : {}),
            },
          });
        }
        break;
      case 'vocals.generate_drop':
        if (typeof p.text === 'string' && p.text.trim()) {
          const barsNum = Number(p.bars);
          clean.push({
            type: item.type,
            params: {
              text: p.text.trim().slice(0, 160),
              ...(typeof p.name === 'string' && p.name.trim() ? { name: p.name.trim().slice(0, 32) } : {}),
              ...(typeof p.style === 'string' && p.style.trim() ? { style: p.style.trim().slice(0, 160) } : {}),
              ...(typeof p.voice === 'string' && p.voice.trim() ? { voice: p.voice.trim() } : {}),
              bars: barsNum === 2 ? 2 : 4,
              ...(typeof p.pitchSemitones === 'number' && Number.isFinite(p.pitchSemitones)
                ? { pitchSemitones: Math.max(-12, Math.min(12, Math.round(p.pitchSemitones))) }
                : {}),
            },
          });
        }
        break;
    }
  }
  return clean;
}

const VALID_TTS_VOICES = new Set(['Kore', 'Aoede', 'Puck', 'Fenrir', 'Charon', 'Zephyr']);

function ensureWavAudio(audioBase64, mimeType) {
  const buf = Buffer.from(audioBase64, 'base64');
  const isRiff = buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF';
  const lowerMime = (mimeType || '').toLowerCase();
  if (isRiff || lowerMime.includes('mpeg') || lowerMime.includes('mp3') || lowerMime.includes('ogg')) {
    return { audioBase64, mimeType: isRiff ? 'audio/wav' : mimeType };
  }
  const rateMatch = lowerMime.match(/rate=(\d+)/);
  const sampleRate = rateMatch ? Number(rateMatch[1]) || 24000 : 24000;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + buf.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(buf.length, 40);
  return {
    audioBase64: Buffer.concat([header, buf]).toString('base64'),
    mimeType: 'audio/wav',
  };
}

function sendJson(res, statusCode, data) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

function readJsonBody(req, maxBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function serveStaticFile(req, res, urlPath) {
  let cleanPath = decodeURIComponent(urlPath);
  if (cleanPath === '/') cleanPath = '/index.html';

  const resolved = path.resolve(DIST_DIR, `.${cleanPath}`);
  if (!resolved.startsWith(DIST_DIR)) {
    res.statusCode = 403;
    res.end('Forbidden');
    return;
  }

  let filePath = resolved;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
  if (ext === '.html') {
    res.setHeader('Cache-Control', 'no-cache');
  } else {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  }
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  if (urlPath === '/api/health' && req.method === 'GET') {
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    const model = (process.env.GEMINI_MODEL || DEFAULT_MODEL).trim();
    sendJson(res, 200, {
      ok: true,
      apiKeyConfigured: Boolean(apiKey),
      model,
      message: apiKey
        ? `Connected to ${model} via server-side proxy.`
        : 'GEMINI_API_KEY is not configured. Using offline command parser until a Gemini API key is configured.',
    });
    return;
  }

  if (urlPath === '/api/command' && req.method === 'POST') {
    const startedAt = Date.now();
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    const model = (process.env.GEMINI_MODEL || DEFAULT_MODEL).trim();

    if (!apiKey) {
      sendJson(res, 503, {
        error: 'MISSING_API_KEY',
        message:
          'GEMINI_API_KEY is not configured on the server. Enable Demo Parser mode to test quantized voice and text commands right away, or configure GEMINI_API_KEY for live Gemini Helium.',
        model,
      });
      return;
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      const code = err instanceof Error ? err.message : 'BAD_REQUEST';
      sendJson(res, code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, {
        error: code,
        message: code === 'PAYLOAD_TOO_LARGE' ? 'Audio recording exceeded 8MB limit.' : 'Invalid JSON body.',
      });
      return;
    }

    const transcript = typeof body.transcript === 'string' ? body.transcript.trim() : '';
    const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64.trim() : '';
    const audioMimeType =
      typeof body.audioMimeType === 'string' && body.audioMimeType.trim()
        ? body.audioMimeType.trim()
        : 'audio/webm';
    const mode = body.mode === 'hum' ? 'hum' : 'command';
    const currentState = body.currentState ?? {};

    if (!transcript && !audioBase64) {
      sendJson(res, 400, { error: 'EMPTY_INPUT', message: 'Provide transcript or audioBase64.' });
      return;
    }

    try {
      const ai = new GoogleGenAI({ apiKey });
      const parts = [{ text: `Current Studio State:\n${JSON.stringify(currentState, null, 2)}` }];
      if (audioBase64) {
        parts.push({ inlineData: { mimeType: audioMimeType, data: audioBase64 } });
        parts.push({
          text:
            mode === 'hum'
              ? 'Transcribe the hummed/sung melody into a transcribe_melody action aligned to the active chords and BPM.'
              : 'Transcribe the spoken studio command in "transcript" and return the matching studio actions.',
        });
      }
      if (transcript) {
        parts.push({ text: `Musician Command: "${transcript}"` });
      }

      const isTransientOverload = (e) => {
        const msg = (e instanceof Error ? e.message : String(e)).toLowerCase();
        return (
          msg.includes('503') ||
          msg.includes('unavailable') ||
          msg.includes('high demand') ||
          msg.includes('overloaded') ||
          msg.includes('temporarily')
        );
      };
      const isRateLimited = (e) => {
        const msg = (e instanceof Error ? e.message : String(e)).toLowerCase();
        return msg.includes('429') || msg.includes('resource_exhausted') || msg.includes('quota') || msg.includes('rate');
      };
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const fallbackChain = Array.from(
        new Set([model, 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']),
      );

      let response = null;
      let usedModel = model;
      let lastErr = null;

      for (let idx = 0; idx < fallbackChain.length; idx += 1) {
        const candidateModel = fallbackChain[idx];
        const isLite = candidateModel.includes('lite');
        const thinkingLevel =
          candidateModel === 'gemini-helium' ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW;
        const maxAttempts = idx === 0 ? 2 : 1;

        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          try {
            response = await ai.models.generateContent({
              model: candidateModel,
              contents: [{ role: 'user', parts }],
              config: {
                systemInstruction: SYSTEM_INSTRUCTION,
                ...(isLite ? {} : { thinkingConfig: { thinkingLevel } }),
                responseMimeType: 'application/json',
                responseJsonSchema: ACTION_RESPONSE_JSON_SCHEMA,
                temperature: 0.25,
              },
            });
            usedModel =
              idx === 0 ? candidateModel : `${candidateModel} (auto-fallback from ${model})`;
            break;
          } catch (e) {
            lastErr = e;
            const notFound = (e instanceof Error ? e.message : String(e)).toLowerCase().includes('404');
            if (isRateLimited(e) || notFound) break;
            if (!isTransientOverload(e)) throw e;
            if (attempt < maxAttempts) await sleep(600);
          }
        }
        if (response) break;
      }

      if (!response) {
        throw lastErr ?? new Error('503 UNAVAILABLE: All Gemini models are experiencing high demand.');
      }

      const rawText = (response.text || '').trim();
      const parsed = JSON.parse(rawText);
      const actions = sanitizeActions(parsed.actions);

      sendJson(res, 200, {
        summary: parsed.summary || `Executed ${actions.length} studio action(s).`,
        transcript: parsed.transcript || transcript || undefined,
        actions,
        model: usedModel,
        latencyMs: Date.now() - startedAt,
        rawText,
        source: 'gemini-helium',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const lower = msg.toLowerCase();
      const is429 = lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota') || lower.includes('rate');
      const is503 = lower.includes('503') || lower.includes('unavailable');
      sendJson(res, is429 ? 429 : is503 ? 503 : 502, {
        error: is429 ? 'RATE_LIMITED' : is503 ? 'MODEL_OVERLOADED' : 'GEMINI_API_ERROR',
        message: is429
          ? 'Gemini API rate limit reached across primary & fallback models. Wait ~20–30 seconds and try again.'
          : is503
            ? 'Gemini Helium and fallback models are temporarily overloaded (503). Retry in a few seconds.'
            : `Gemini request failed: ${msg}`,
        model,
      });
    }
    return;
  }

  if (urlPath === '/api/vocal-tts' && req.method === 'POST') {
    const startedAt = Date.now();
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();

    if (!apiKey) {
      sendJson(res, 503, {
        error: 'MISSING_API_KEY',
        message: 'GEMINI_API_KEY is not configured on the server. Configure GEMINI_API_KEY to synthesize AI vocal drops.',
      });
      return;
    }

    let body;
    try {
      body = await readJsonBody(req, 1024 * 1024);
    } catch {
      sendJson(res, 400, { error: 'INVALID_JSON', message: 'Request body must be valid JSON.' });
      return;
    }

    const text = typeof body.text === 'string' ? body.text.trim().slice(0, 180) : '';
    const style =
      typeof body.style === 'string' && body.style.trim()
        ? body.style.trim().slice(0, 180)
        : 'soulful, warm, rhythmic deep house studio vocalist';
    const rawVoice = typeof body.voice === 'string' ? body.voice.trim() : 'Kore';
    const voiceName = VALID_TTS_VOICES.has(rawVoice) ? rawVoice : 'Kore';

    if (!text) {
      sendJson(res, 400, { error: 'EMPTY_TEXT', message: 'Enter a vocal phrase to generate.' });
      return;
    }

    try {
      const ai = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
      const ttsModels = [
        'gemini-3.8-flash-tts',
        'gemini-3.8-flash-lite-tts',
        'gemini-2.5-flash-preview-tts',
      ];

      let audioBase64 = '';
      let audioMimeType = 'audio/wav';
      let usedModel = ttsModels[0];
      let lastErr = null;

      for (const candidateModel of ttsModels) {
        try {
          const is38 = candidateModel.includes('3.8');
          const part = is38
            ? { text, speechMetadata: { style } }
            : { text: style ? `Speak in a ${style} style: ${text}` : text };

          const response = await ai.models.generateContent({
            model: candidateModel,
            contents: [{ role: 'user', parts: [part] }],
            config: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
            },
          });

          const parts = response.candidates?.[0]?.content?.parts ?? [];
          const audioPart = parts.find((pt) => Boolean(pt.inlineData?.data));
          if (audioPart?.inlineData?.data) {
            audioBase64 = audioPart.inlineData.data;
            audioMimeType = audioPart.inlineData.mimeType || 'audio/wav';
            usedModel = candidateModel;
            break;
          }
          lastErr = new Error(`Model ${candidateModel} returned no audio data.`);
        } catch (e) {
          lastErr = e;
          const msg = (e instanceof Error ? e.message : String(e)).toLowerCase();
          if (msg.includes('401') || msg.includes('403') || msg.includes('api key')) {
            throw e;
          }
        }
      }

      if (!audioBase64) {
        throw lastErr ?? new Error('Gemini TTS models did not return audio.');
      }

      const normalized = ensureWavAudio(audioBase64, audioMimeType);
      sendJson(res, 200, {
        audioBase64: normalized.audioBase64,
        mimeType: normalized.mimeType,
        model: usedModel,
        voice: voiceName,
        latencyMs: Date.now() - startedAt,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const lower = msg.toLowerCase();
      const is429 = lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota');
      const is503 = lower.includes('503') || lower.includes('unavailable');
      sendJson(res, is429 ? 429 : is503 ? 503 : 502, {
        error: is429 ? 'RATE_LIMITED' : is503 ? 'MODEL_OVERLOADED' : 'TTS_ERROR',
        message: is429
          ? 'Gemini TTS rate limit reached. Wait ~20 seconds and retry.'
          : is503
            ? 'Gemini TTS is briefly busy (503). Retry in a few seconds.'
            : `Vocal synthesis failed: ${msg}`,
      });
    }
    return;
  }

  serveStaticFile(req, res, urlPath);
});

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || (process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1');

server.listen(PORT, HOST, () => {
  console.log(`Helium Studio listening on http://localhost:${PORT}`);
});
