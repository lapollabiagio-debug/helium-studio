import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Connect, Plugin } from 'vite';
import dotenv from 'dotenv';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';

const DEFAULT_MODEL = 'gemini-helium';

const SYSTEM_INSTRUCTION = `You are the live musical director and real-time DAW command compiler for Helium Studio, a browser-based 4-track synthesizer studio (Drums, Bassline, Harmony, Lead).

Translate the musician's spoken instruction, text prompt, or hummed/sung audio clip into a precise array of typed studio actions. Every action you emit is quantized to the next bar boundary.

Supported action types and exact parameter semantics:
1. "compose.set_style"
   - params.style: one of "afro_house" | "disco" | "melodic_techno" | "live_drums"
2. "compose.set_bpm"
   - params.bpm: number between 60 and 180
3. "compose.set_progression"
   - params.chords: array of 2 to 8 standard chord symbols, e.g. ["Dm7", "G7", "Cmaj7", "A7"] or ["Am9", "Fmaj7", "Dm9", "Em7"]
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
     • For lead: "analog_lead" | "bell_synth" | "flute_synth" | "acid_lead"
     • For drums: "afro_perc" | "disco_vintage" | "techno_punch" | "acoustic_live" | "808" | "909"
   - params.effects: array of effect tags such as ["leslie", "phaser", "reverb", "chorus", "delay", "warm_saturation"]
7. "drums.set_kit"
   - params.kit: one of "afro_perc" | "disco_vintage" | "techno_punch" | "acoustic_live" | "808" | "909"
8. "transcribe_melody"
   - params.notes: array of { note: string (scientific pitch like "E5", "G4", "Bb4"), beat: number (0 to 15.75 in 4-bar 4/4 loop), duration: string ("16n" | "8n" | "8n." | "4n" | "2n"), velocity?: number (0.4 to 1.0) }

9. "tracks.add"
   - Adds a brand-new live synthesized track channel to the song, harmonized to the active chords!
   - params.name: short display name, e.g. "Funk Guitar", "Arpeggiator", "Warm Strings", "Brass Stabs", "Percussion", "Counter Lead"
   - params.instrument: one of "arpeggiator" | "strings_pad" | "funk_guitar" | "brass_stabs" | "percussion" | "counter_melody"
   - params.pattern: optional one of "arp_up" | "arp_down" | "arp_bounce" | "sustain_swell" | "funk_16th" | "offbeat_stabs" | "poly_perc" | "melodic_counter"
   - params.effects: optional array of effect tags e.g. ["phaser", "chorus", "delay", "reverb"]
   - params.volumeDb: optional number (-24 to 0)
   - params.notes: optional melody notes array for "counter_melody"
10. "tracks.remove"
   - Removes a dynamically added custom track (or "all" to remove all custom tracks)
   - params.target: track id, display name, instrument keyword (e.g. "guitar", "strings", "arp"), or "all"
11. "tracks.set_mixer"
   - Mute, unmute, solo, or adjust level of any core or custom track
   - params.track: core track ("drums" | "bass" | "harmony" | "lead") or custom track name
   - params.muted: optional boolean
   - params.solo: optional boolean
   - params.volumeDb: optional number (-30 to +6)

Rules:
- Emit ALL actions implied by the user's request in a single turn (for example, "Switch to a disco groove at 120 BPM and add a funky guitar track" emits compose.set_style, compose.set_bpm, and tracks.add).
- "Go live drums" -> emit compose.set_style ({ style: "live_drums" }) AND drums.set_kit ({ kit: "acoustic_live" }).
- "Swap the keys to an organ with a Leslie speaker and phaser" -> emit voice_engine ({ track: "harmony", preset: "organ_leslie", effects: ["leslie", "phaser", "reverb"] }) and optionally compose.generate_harmony ({ voicings: "jazz_extended", rhythm: "organ_comp" }) if appropriate.
- When the user says "Add a ...", "Layer in ...", or "Bring in ..." a new instrument (guitar, arp, strings, brass, percussion, counter melody), emit tracks.add!
- When the user says "Remove / delete / drop the ..." custom track, emit tracks.remove!
- When the user says "Mute / unmute / solo / turn down / turn up the ...", emit tracks.set_mixer!
- If the user provides an audio clip of humming or singing (mode="hum"), transcribe the pitch contour and rhythm musically into transcribe_melody notes aligned to the active chord progression, and set "transcript" to a brief description of what was sung/hummed.
- If the user provides spoken voice audio (mode="command"), transcribe the words into "transcript" and compile them into studio actions.
- Keep "summary" concise (1 short sentence, studio-console tone).
- Only output valid JSON matching the schema.`;

const ACTION_RESPONSE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    summary: {
      type: 'string',
      description: 'Short 1-sentence confirmation of the musical changes applied.',
    },
    transcript: {
      type: 'string',
      description: 'Transcribed speech or description of hummed melody when audio input was sent.',
    },
    actions: {
      type: 'array',
      description: 'Ordered list of typed studio actions to execute on the next bar boundary.',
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
            ],
          },
          params: {
            type: 'object',
            properties: {
              style: {
                type: 'string',
                enum: ['afro_house', 'disco', 'melodic_techno', 'live_drums'],
              },
              bpm: { type: 'number' },
              chords: {
                type: 'array',
                items: { type: 'string' },
              },
              pattern: { type: 'string' },
              vibe: { type: 'string' },
              voicings: { type: 'string' },
              rhythm: { type: 'string' },
              track: { type: 'string' },
              preset: { type: 'string' },
              effects: {
                type: 'array',
                items: { type: 'string' },
              },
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
                ],
              },
              target: { type: 'string' },
              muted: { type: 'boolean' },
              solo: { type: 'boolean' },
              volumeDb: { type: 'number' },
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

interface RawAction {
  type?: string;
  params?: Record<string, unknown>;
}

function sanitizeActions(rawActions: unknown): Array<{ type: string; params: Record<string, unknown> }> {
  if (!Array.isArray(rawActions)) return [];
  const clean: Array<{ type: string; params: Record<string, unknown> }> = [];

  for (const item of rawActions as RawAction[]) {
    if (!item || typeof item.type !== 'string') continue;
    const p = (item.params && typeof item.params === 'object' ? item.params : {}) as Record<
      string,
      unknown
    >;

    switch (item.type) {
      case 'compose.set_style':
        if (typeof p.style === 'string') {
          clean.push({ type: item.type, params: { style: p.style } });
        }
        break;
      case 'compose.set_bpm':
        if (typeof p.bpm === 'number' && Number.isFinite(p.bpm)) {
          clean.push({
            type: item.type,
            params: { bpm: Math.max(60, Math.min(180, Math.round(p.bpm))) },
          });
        }
        break;
      case 'compose.set_progression':
        if (Array.isArray(p.chords) && p.chords.length > 0) {
          clean.push({
            type: item.type,
            params: { chords: p.chords.map((c) => String(c).trim()).filter(Boolean) },
          });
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
        if (typeof p.kit === 'string') {
          clean.push({ type: item.type, params: { kit: p.kit } });
        }
        break;
      case 'transcribe_melody':
        if (Array.isArray(p.notes) && p.notes.length > 0) {
          clean.push({
            type: item.type,
            params: {
              notes: p.notes
                .filter((n): n is Record<string, unknown> => Boolean(n && typeof n === 'object'))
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
              ...(typeof p.volumeDb === 'number' && Number.isFinite(p.volumeDb)
                ? { volumeDb: p.volumeDb }
                : {}),
              ...(Array.isArray(p.notes) && p.notes.length > 0
                ? {
                    notes: p.notes
                      .filter((n): n is Record<string, unknown> => Boolean(n && typeof n === 'object'))
                      .map((n) => ({
                        note: String(n.note ?? 'C5'),
                        beat: Number(n.beat ?? 0),
                        duration: String(n.duration ?? '8n'),
                        ...(typeof n.velocity === 'number' ? { velocity: n.velocity } : {}),
                      })),
                  }
                : {}),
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
              ...(typeof p.volumeDb === 'number' && Number.isFinite(p.volumeDb)
                ? { volumeDb: p.volumeDb }
                : {}),
            },
          });
        }
        break;
    }
  }

  return clean;
}

function readRuntimeEnv(projectRoot: string): { apiKey: string; model: string } {
  const envFile = path.resolve(projectRoot, '.env');
  let parsed: Record<string, string> = {};
  if (fs.existsSync(envFile)) {
    try {
      parsed = dotenv.parse(fs.readFileSync(envFile));
    } catch {
      parsed = {};
    }
  }
  const apiKey = (process.env.GEMINI_API_KEY || parsed.GEMINI_API_KEY || '').trim();
  const model = (process.env.GEMINI_MODEL || parsed.GEMINI_MODEL || DEFAULT_MODEL).trim();
  return { apiKey, model };
}

async function readJsonBody(req: IncomingMessage, maxBytes = 8 * 1024 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;

    req.on('data', (chunk: Buffer) => {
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
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });

    req.on('error', (err) => reject(err));
  });
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

function attachApiMiddleware(middlewares: Connect.Server, projectRoot: string): void {
  middlewares.use(async (req, res, next) => {
    const urlPath = (req.url || '').split('?')[0];

    if (urlPath === '/api/health' && req.method === 'GET') {
      const { apiKey, model } = readRuntimeEnv(projectRoot);
      sendJson(res, 200, {
        ok: true,
        apiKeyConfigured: Boolean(apiKey),
        model,
        message: apiKey
          ? `Connected to ${model} via server-side proxy.`
          : 'GEMINI_API_KEY is missing. Copy .env.example to .env and add your Gemini API key.',
      });
      return;
    }

    if (urlPath === '/api/command' && req.method === 'POST') {
      const startedAt = Date.now();
      const { apiKey, model } = readRuntimeEnv(projectRoot);

      if (!apiKey) {
        sendJson(res, 503, {
          error: 'MISSING_API_KEY',
          message:
            'GEMINI_API_KEY is not configured in your local .env file. Copy .env.example to .env, add GEMINI_API_KEY=your_key, and retry (or enable Demo Parser mode to test the audio engine offline).',
          model,
        });
        return;
      }

      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        const code = err instanceof Error ? err.message : 'BAD_REQUEST';
        sendJson(res, code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, {
          error: code,
          message:
            code === 'PAYLOAD_TOO_LARGE'
              ? 'Recorded audio clip exceeded the 8MB limit. Keep recordings under ~12 seconds.'
              : 'Request body must be valid JSON.',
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
        sendJson(res, 400, {
          error: 'EMPTY_INPUT',
          message: 'Provide either a text/voice transcript or an audioBase64 recording.',
        });
        return;
      }

      try {
        const ai = new GoogleGenAI({ apiKey });
        const parts: Array<
          | { text: string }
          | { inlineData: { mimeType: string; data: string } }
        > = [
          {
            text: `Current Studio State:\n${JSON.stringify(currentState, null, 2)}`,
          },
        ];

        if (audioBase64) {
          parts.push({
            inlineData: {
              mimeType: audioMimeType,
              data: audioBase64,
            },
          });
          parts.push({
            text:
              mode === 'hum'
                ? 'The musician just hummed or sang a melody in the attached audio clip. Transcribe it cleanly into a transcribe_melody action aligned to the current BPM and chord progression.'
                : 'The musician spoke a live studio production command in the attached audio clip. Transcribe it in "transcript" and return the matching studio actions.',
          });
        }

        if (transcript) {
          parts.push({
            text: `Musician Command: "${transcript}"`,
          });
        }

        const isTransientOverload = (e: unknown): boolean => {
          const msg = (e instanceof Error ? e.message : String(e)).toLowerCase();
          return (
            msg.includes('503') ||
            msg.includes('unavailable') ||
            msg.includes('high demand') ||
            msg.includes('overloaded') ||
            msg.includes('temporarily')
          );
        };

        const isRateLimited = (e: unknown): boolean => {
          const msg = (e instanceof Error ? e.message : String(e)).toLowerCase();
          return msg.includes('429') || msg.includes('resource_exhausted') || msg.includes('quota') || msg.includes('rate');
        };

        const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

        const fallbackChain = Array.from(
          new Set([
            model,
            'gemini-4-hydrogen',
            'gemini-3.8-flash',
            'gemini-3.5-flash-lite',
            'gemini-3.1-flash-lite',
          ]),
        );

        let response: Awaited<ReturnType<typeof ai.models.generateContent>> | null = null;
        let usedModel = model;
        let lastErr: unknown = null;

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
              const overload = isTransientOverload(e);
              const limited = isRateLimited(e);
              const notFound = (e instanceof Error ? e.message : String(e)).toLowerCase().includes('404');

              if (limited || notFound) {
                // Immediately move to next fallback model (different quota pool)
                break;
              }
              if (!overload) {
                throw e;
              }
              if (attempt < maxAttempts) {
                await sleep(600);
              }
            }
          }

          if (response) break;
        }

        if (!response) {
          throw lastErr ?? new Error('503 UNAVAILABLE: All Gemini models are currently busy.');
        }

        const rawText = (response.text || '').trim();
        let parsed: { summary?: string; transcript?: string; actions?: unknown };
        try {
          parsed = JSON.parse(rawText);
        } catch {
          sendJson(res, 502, {
            error: 'INVALID_MODEL_JSON',
            message: 'Gemini returned non-JSON output. Check model configuration and retry.',
            rawText,
          });
          return;
        }

        const actions = sanitizeActions(parsed.actions);
        const latencyMs = Date.now() - startedAt;

        sendJson(res, 200, {
          summary: parsed.summary || `Executed ${actions.length} studio action(s).`,
          transcript: parsed.transcript || transcript || undefined,
          actions,
          model: usedModel,
          latencyMs,
          rawText,
          source: 'gemini-helium',
        });
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const lower = errMsg.toLowerCase();
        let status = 502;
        let errorCode = 'GEMINI_API_ERROR';
        let friendlyMessage = `Gemini request failed: ${errMsg}`;

        if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota') || lower.includes('rate')) {
          status = 429;
          errorCode = 'RATE_LIMITED';
          const retryMatch = errMsg.match(/retry in\s+([\d.]+s)/i);
          const hint = retryMatch ? ` Retry in ~${retryMatch[1]}.` : ' Wait ~20–30 seconds and try again.';
          friendlyMessage = `Gemini API rate limit reached across primary & fallback models.${hint} Tip: use "Start Talking" instead of Continuous Listening when music is playing on speakers, or check your quota in Google AI Studio.`;
        } else if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand')) {
          status = 503;
          errorCode = 'MODEL_OVERLOADED';
          friendlyMessage =
            'Gemini Helium and fallback models are briefly overloaded (HTTP 503). Retry in a few seconds.';
        } else if (lower.includes('api key') || lower.includes('401') || lower.includes('403') || lower.includes('permission')) {
          status = 401;
          errorCode = 'INVALID_API_KEY';
          friendlyMessage =
            'Your GEMINI_API_KEY was rejected by the Gemini API. Verify the key in .env and ensure it has access to gemini-helium.';
        } else if (lower.includes('404') || lower.includes('not found')) {
          status = 404;
          errorCode = 'MODEL_NOT_FOUND';
          friendlyMessage = `Model "${model}" was not found for your API key. Check GEMINI_MODEL in .env (default: gemini-helium).`;
        }

        sendJson(res, status, {
          error: errorCode,
          message: friendlyMessage,
          model,
        });
      }
      return;
    }

    next();
  });
}

export function geminiProxyPlugin(): Plugin {
  let projectRoot = process.cwd();

  return {
    name: 'helium-studio-gemini-proxy',
    configResolved(config) {
      projectRoot = config.root;
    },
    configureServer(server) {
      attachApiMiddleware(server.middlewares, projectRoot);
    },
    configurePreviewServer(server) {
      attachApiMiddleware(server.middlewares, projectRoot);
    },
  };
}
