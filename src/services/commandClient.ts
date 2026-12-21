import type {
  GeminiCommandResponse,
  HealthStatus,
  StudioAction,
  StudioState,
} from '../types/studio';

export class StudioApiError extends Error {
  public readonly code: string;
  public readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'StudioApiError';
    this.code = code;
    this.status = status;
  }
}

export async function fetchHealth(): Promise<HealthStatus> {
  const res = await fetch('/api/health', { cache: 'no-store' });
  if (!res.ok) {
    throw new StudioApiError('HEALTH_FAILED', 'Unable to reach local Helium Studio backend.', res.status);
  }
  return (await res.json()) as HealthStatus;
}

export interface SendCommandOptions {
  transcript?: string;
  audioBase64?: string;
  audioMimeType?: string;
  mode?: 'command' | 'hum';
  currentState: StudioState;
}

export async function sendGeminiCommand(
  options: SendCommandOptions,
): Promise<GeminiCommandResponse> {
  const res = await fetch('/api/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;

  if (!res.ok) {
    throw new StudioApiError(
      typeof data.error === 'string' ? data.error : 'API_ERROR',
      typeof data.message === 'string'
        ? data.message
        : `Request failed with HTTP ${res.status}`,
      res.status,
    );
  }

  return data as unknown as GeminiCommandResponse;
}

export interface GenerateVocalDropOptions {
  text: string;
  style?: string;
  voice?: string;
}

export interface VocalTtsResponse {
  audioBase64: string;
  mimeType: string;
  model: string;
  voice: string;
  latencyMs: number;
}

export async function generateVocalDrop(
  options: GenerateVocalDropOptions,
): Promise<VocalTtsResponse> {
  const res = await fetch('/api/vocal-tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;

  if (!res.ok) {
    throw new StudioApiError(
      typeof data.error === 'string' ? data.error : 'TTS_ERROR',
      typeof data.message === 'string'
        ? data.message
        : `Vocal TTS request failed with HTTP ${res.status}`,
      res.status,
    );
  }

  return data as unknown as VocalTtsResponse;
}

/**
 * Optional local demo parser (strictly opt-in via UI toggle) so users can audition
 * the quantized 4-track audio engine before adding a GEMINI_API_KEY.
 */
export function runOfflineDemoParser(
  transcript: string,
  currentState: StudioState,
): GeminiCommandResponse {
  const started = performance.now();
  const text = transcript.trim();
  const lower = text.toLowerCase();
  const actions: StudioAction[] = [];

  // BPM detection
  const bpmMatch = lower.match(/\b(\d{2,3})\s*bpm\b|\btempo\s*(?:to\s*)?(\d{2,3})\b|\bat\s+(\d{2,3})\b/);
  if (bpmMatch) {
    const val = Number(bpmMatch[1] || bpmMatch[2] || bpmMatch[3]);
    if (val >= 60 && val <= 180) {
      actions.push({ type: 'compose.set_bpm', params: { bpm: val } });
    }
  } else if (lower.includes('faster') || lower.includes('speed up')) {
    actions.push({
      type: 'compose.set_bpm',
      params: { bpm: Math.min(180, currentState.bpm + 6) },
    });
  } else if (lower.includes('slower') || lower.includes('slow down')) {
    actions.push({
      type: 'compose.set_bpm',
      params: { bpm: Math.max(60, currentState.bpm - 6) },
    });
  }

  // Style detection
  if (lower.includes('disco')) {
    actions.push({ type: 'compose.set_style', params: { style: 'disco' } });
    actions.push({
      type: 'compose.generate_bassline',
      params: { pattern: 'octave_disco', vibe: 'disco_octave' },
    });
    actions.push({
      type: 'compose.generate_harmony',
      params: { voicings: 'tight_stab', rhythm: 'disco_chop' },
    });
  } else if (lower.includes('techno') || lower.includes('melodic')) {
    actions.push({ type: 'compose.set_style', params: { style: 'melodic_techno' } });
    actions.push({
      type: 'compose.generate_bassline',
      params: { pattern: 'rolling_16ths', vibe: 'rolling_techno' },
    });
  } else if (lower.includes('afro')) {
    actions.push({ type: 'compose.set_style', params: { style: 'afro_house' } });
  } else if (lower.includes('live drum') || lower.includes('acoustic drum')) {
    actions.push({ type: 'compose.set_style', params: { style: 'live_drums' } });
    actions.push({ type: 'drums.set_kit', params: { kit: 'acoustic_live' } });
  }

  // Drum kit overrides
  if (lower.includes('808')) {
    actions.push({ type: 'drums.set_kit', params: { kit: '808' } });
  } else if (lower.includes('909')) {
    actions.push({ type: 'drums.set_kit', params: { kit: '909' } });
  }

  // Chord progression detection (matches patterns like "Dm7 - G7 - Cmaj7" or "Am9 Fmaj7 Dm9 Em7")
  const chordMatches = text.match(
    /\b[A-G][#b]?(?:maj7|maj9|min7|m7b5|m9|m7|m11|m|dim|aug|sus2|sus4|add9|13|11|9|7|6)?(?:\/[A-G][#b]?)?\b/g,
  );
  const filteredChords = (chordMatches || []).filter((token) => {
    // Avoid matching standalone English word "A" unless followed by chord extension or other chords
    if (token === 'A' && !lower.includes('progression') && !lower.includes('chord')) return false;
    return /^[A-G]/.test(token);
  });
  if (filteredChords.length >= 2) {
    actions.push({
      type: 'compose.set_progression',
      params: { chords: filteredChords.slice(0, 8) },
    });
  }

  // Harmony & Lead voice engines
  if (lower.includes('organ') || lower.includes('leslie') || lower.includes('hammond')) {
    const effects = ['leslie', 'reverb'];
    if (lower.includes('phaser')) effects.push('phaser');
    if (lower.includes('lead') || lower.includes('melody')) {
      actions.push({
        type: 'voice_engine',
        params: { track: 'lead', preset: 'organ_lead', effects },
      });
    } else {
      actions.push({
        type: 'voice_engine',
        params: { track: 'harmony', preset: 'organ_leslie', effects },
      });
      actions.push({
        type: 'compose.generate_harmony',
        params: { voicings: 'jazz_extended', rhythm: 'organ_comp' },
      });
    }
  } else if (lower.includes('pad') || lower.includes('warm pad')) {
    actions.push({
      type: 'voice_engine',
      params: { track: 'harmony', preset: 'warm_pad', effects: ['chorus', 'reverb'] },
    });
    actions.push({
      type: 'compose.generate_harmony',
      params: { voicings: 'open_triad', rhythm: 'pad_sustain' },
    });
  } else if (lower.includes('rhodes') || lower.includes('electric piano')) {
    actions.push({
      type: 'voice_engine',
      params: { track: 'harmony', preset: 'rhodes', effects: ['chorus', 'reverb'] },
    });
  } else if (lower.includes('pluck')) {
    actions.push({
      type: 'voice_engine',
      params: { track: 'harmony', preset: 'pluck', effects: ['delay', 'reverb'] },
    });
    actions.push({
      type: 'compose.generate_harmony',
      params: { voicings: 'tight_stab', rhythm: 'arpeggio' },
    });
  }

  // Bass voice engine
  if (lower.includes('acid') || lower.includes('303')) {
    actions.push({
      type: 'voice_engine',
      params: { track: 'bass', preset: 'acid_303', effects: ['warm_saturation'] },
    });
  } else if (lower.includes('reese')) {
    actions.push({
      type: 'voice_engine',
      params: { track: 'bass', preset: 'reese_warm', effects: ['warm_saturation'] },
    });
  }

  // Dynamic track add/remove/mute/solo detection
  const wantsAdd = /\b(add|layer|bring in|create|new)\b/.test(lower);
  const wantsRemove = /\b(remove|delete|drop|clear|kill)\b/.test(lower);

  if (wantsRemove) {
    if (lower.includes('all') || lower.includes('custom')) {
      actions.push({ type: 'tracks.remove', params: { target: 'all' } });
    } else if (lower.includes('guitar')) {
      actions.push({ type: 'tracks.remove', params: { target: 'guitar' } });
    } else if (lower.includes('string')) {
      actions.push({ type: 'tracks.remove', params: { target: 'strings' } });
    } else if (lower.includes('arp')) {
      actions.push({ type: 'tracks.remove', params: { target: 'arpeggiator' } });
    } else if (lower.includes('brass') || lower.includes('horn')) {
      actions.push({ type: 'tracks.remove', params: { target: 'brass' } });
    } else if (lower.includes('perc') || lower.includes('conga') || lower.includes('shaker')) {
      actions.push({ type: 'tracks.remove', params: { target: 'percussion' } });
    } else if (lower.includes('counter')) {
      actions.push({ type: 'tracks.remove', params: { target: 'counter' } });
    } else if (lower.includes('choir') || lower.includes('vocal')) {
      actions.push({ type: 'tracks.remove', params: { target: 'vocal' } });
    }
  } else if (wantsAdd || lower.includes('vocal saying') || lower.includes('vocal drop')) {
    const sayingMatch = text.match(/(?:saying|with words|chanting|vocal drop)\s+["']?([^"'\n.!?]+)["']?/i);
    if (sayingMatch && sayingMatch[1]?.trim()) {
      actions.push({
        type: 'vocals.generate_drop',
        params: {
          text: sayingMatch[1].trim(),
          name: 'AI Vocal',
          voice: lower.includes('deep') || lower.includes('male') ? 'Fenrir' : 'Kore',
          bars: lower.includes('2 bar') ? 2 : 4,
          style: 'soulful, warm, rhythmic deep house studio vocalist',
        },
      });
    } else if (lower.includes('choir') || lower.includes('vocal chop') || lower.includes('vocals') || lower.includes('vocal')) {
      const chops = lower.includes('chop');
      actions.push({
        type: 'tracks.add',
        params: {
          name: chops ? 'Vocal Chops' : 'Vocal Choir',
          instrument: 'vocal_choir',
          pattern: chops ? 'vocal_chops' : 'choir_swell',
          effects: ['formant', 'chorus', 'reverb'],
        },
      });
    } else if (lower.includes('guitar') || lower.includes('funk')) {
      actions.push({
        type: 'tracks.add',
        params: {
          name: 'Funk Guitar',
          instrument: 'funk_guitar',
          pattern: 'funk_16th',
          effects: ['chorus', 'phaser'],
        },
      });
    } else if (lower.includes('arp')) {
      actions.push({
        type: 'tracks.add',
        params: {
          name: 'Arpeggiator',
          instrument: 'arpeggiator',
          pattern: lower.includes('down') ? 'arp_down' : lower.includes('bounce') ? 'arp_bounce' : 'arp_up',
          effects: ['delay', 'reverb'],
        },
      });
    } else if (lower.includes('string')) {
      actions.push({
        type: 'tracks.add',
        params: {
          name: 'Warm Strings',
          instrument: 'strings_pad',
          pattern: 'sustain_swell',
          effects: ['chorus', 'reverb'],
        },
      });
    } else if (lower.includes('brass') || lower.includes('horn') || lower.includes('stab')) {
      actions.push({
        type: 'tracks.add',
        params: {
          name: 'Brass Stabs',
          instrument: 'brass_stabs',
          pattern: 'offbeat_stabs',
          effects: ['reverb'],
        },
      });
    } else if (lower.includes('perc') || lower.includes('conga') || lower.includes('shaker')) {
      actions.push({
        type: 'tracks.add',
        params: {
          name: 'Percussion',
          instrument: 'percussion',
          pattern: 'poly_perc',
          effects: ['reverb'],
        },
      });
    } else if (lower.includes('counter')) {
      actions.push({
        type: 'tracks.add',
        params: {
          name: 'Counter Lead',
          instrument: 'counter_melody',
          pattern: 'melodic_counter',
          effects: ['delay', 'reverb'],
        },
      });
    }
  }

  // Mute / Unmute / Solo
  const muteMatch = lower.match(/\b(unmute|mute|solo)\s+(?:the\s+)?([a-z0-9_ ]+)/);
  if (muteMatch) {
    const verb = muteMatch[1];
    const target = muteMatch[2].trim().split(/\s+and\s+/)[0].trim();
    if (verb === 'mute') {
      actions.push({ type: 'tracks.set_mixer', params: { track: target, muted: true } });
    } else if (verb === 'unmute') {
      actions.push({ type: 'tracks.set_mixer', params: { track: target, muted: false } });
    } else if (verb === 'solo') {
      actions.push({ type: 'tracks.set_mixer', params: { track: target, solo: true } });
    }
  }

  // Melody generation
  if (!wantsAdd && !wantsRemove && (lower.includes('melody') || lower.includes('lead') || lower.includes('solo') || lower.includes('hook'))) {
    actions.push({
      type: 'transcribe_melody',
      params: {
        notes: [
          { note: 'A4', beat: 0.5, duration: '8n', velocity: 0.8 },
          { note: 'C5', beat: 1.5, duration: '8n', velocity: 0.78 },
          { note: 'D5', beat: 2.0, duration: '4n', velocity: 0.88 },
          { note: 'E5', beat: 3.5, duration: '8n', velocity: 0.75 },
          { note: 'G5', beat: 4.5, duration: '4n', velocity: 0.85 },
          { note: 'E5', beat: 6.0, duration: '8n', velocity: 0.72 },
          { note: 'D5', beat: 6.5, duration: '8n', velocity: 0.76 },
          { note: 'C5', beat: 8.0, duration: '4n.', velocity: 0.82 },
          { note: 'E5', beat: 10.5, duration: '8n', velocity: 0.78 },
          { note: 'G5', beat: 12.0, duration: '4n', velocity: 0.86 },
          { note: 'A5', beat: 14.0, duration: '4n', velocity: 0.9 },
        ],
      },
    });
  }

  const latencyMs = Math.max(1, Math.round(performance.now() - started));
  return {
    summary:
      actions.length > 0
        ? `[Offline Demo] Compiled ${actions.length} quantized action(s).`
        : '[Offline Demo] Try commands with BPM, style (disco/afro house/melodic techno/live drums), chords (Dm7 - G7 - Cmaj7), or voice engines (organ leslie, warm pad, rhodes, pluck).',
    actions,
    transcript: text,
    model: 'offline-demo-parser',
    latencyMs,
    source: 'offline-demo',
  };
}
