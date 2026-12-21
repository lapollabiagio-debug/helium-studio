export type TrackId = 'drums' | 'bass' | 'harmony' | 'lead';

export type GrooveStyle =
  | 'afro_house'
  | 'disco'
  | 'melodic_techno'
  | 'live_drums';

export type DrumKit =
  | 'afro_perc'
  | 'disco_vintage'
  | 'techno_punch'
  | 'acoustic_live'
  | '808'
  | '909';

export type HarmonyPreset = 'organ_leslie' | 'warm_pad' | 'rhodes' | 'pluck';

export type BassPreset = 'analog_sub' | 'acid_303' | 'disco_finger' | 'reese_warm';

export type LeadPreset = 'analog_lead' | 'bell_synth' | 'flute_synth' | 'acid_lead' | 'organ_lead';

export type BassVibe =
  | 'afro_bounce'
  | 'disco_octave'
  | 'rolling_techno'
  | 'live_groove'
  | 'syncopated'
  | 'sub_pulse';

export type HarmonyVoicing = 'house_7th' | 'jazz_extended' | 'open_triad' | 'tight_stab';

export type HarmonyRhythm =
  | 'afro_chords'
  | 'disco_chop'
  | 'pad_sustain'
  | 'organ_comp'
  | 'offbeat_stab'
  | 'arpeggio';

export type CustomInstrument =
  | 'arpeggiator'
  | 'strings_pad'
  | 'funk_guitar'
  | 'brass_stabs'
  | 'percussion'
  | 'counter_melody'
  | 'vocal_choir';

export type CustomTrackPattern =
  | 'arp_up'
  | 'arp_down'
  | 'arp_bounce'
  | 'sustain_swell'
  | 'funk_16th'
  | 'offbeat_stabs'
  | 'poly_perc'
  | 'melodic_counter'
  | 'choir_swell'
  | 'vocal_chops';

export type VocalVoiceName = 'Kore' | 'Aoede' | 'Puck' | 'Fenrir' | 'Charon' | 'Zephyr';

export interface MelodyNote {
  note: string;
  /** 0-indexed beat position within a 4-bar (16-beat) or 1-bar (4-beat) loop */
  beat: number;
  /** Duration in Tone.js notation or beats (e.g. "8n", "4n", "16n", or numeric beats like 0.5) */
  duration: string | number;
  velocity?: number;
}

export interface TrackMixerState {
  muted: boolean;
  solo: boolean;
  /** Volume in decibels (-36 to +6) */
  volumeDb: number;
}

export interface CustomTrack {
  id: string;
  name: string;
  instrument: CustomInstrument;
  pattern: CustomTrackPattern;
  effects: string[];
  muted: boolean;
  solo: boolean;
  volumeDb: number;
  notes?: MelodyNote[];
}

export interface VocalTrack {
  id: string;
  name: string;
  source: 'recorded' | 'tts';
  bars: 2 | 4;
  phrase?: string;
  voice?: string;
  pitchSemitones: number;
  fxWet: boolean;
  muted: boolean;
  solo: boolean;
  volumeDb: number;
  durationSec: number;
}

export interface StudioState {
  bpm: number;
  style: GrooveStyle;
  drumKit: DrumKit;
  chords: string[];
  bass: {
    preset: BassPreset;
    pattern: string;
    vibe: BassVibe;
    cutoffHz: number;
    resonance: number;
    effects: string[];
  };
  harmony: {
    preset: HarmonyPreset;
    voicings: HarmonyVoicing;
    rhythm: HarmonyRhythm;
    effects: string[];
  };
  lead: {
    preset: LeadPreset;
    effects: string[];
    melody: MelodyNote[];
    active: boolean;
  };
  masterVolumeDb: number;
  tracks: Record<TrackId, TrackMixerState>;
  customTracks: CustomTrack[];
  vocalTracks: VocalTrack[];
}

// --- Typed Gemini Helium Action Protocol ---

export interface SetStyleAction {
  type: 'compose.set_style';
  params: {
    style: GrooveStyle;
  };
}

export interface SetBpmAction {
  type: 'compose.set_bpm';
  params: {
    bpm: number;
  };
}

export interface SetProgressionAction {
  type: 'compose.set_progression';
  params: {
    chords: string[];
  };
}

export interface GenerateBasslineAction {
  type: 'compose.generate_bassline';
  params: {
    pattern: string;
    vibe: BassVibe | string;
  };
}

export interface GenerateHarmonyAction {
  type: 'compose.generate_harmony';
  params: {
    voicings: HarmonyVoicing | string;
    rhythm: HarmonyRhythm | string;
  };
}

export interface VoiceEngineAction {
  type: 'voice_engine';
  params: {
    track: TrackId;
    preset: string;
    effects?: string[];
  };
}

export interface SetDrumKitAction {
  type: 'drums.set_kit';
  params: {
    kit: DrumKit | string;
  };
}

export interface TranscribeMelodyAction {
  type: 'transcribe_melody';
  params: {
    notes: MelodyNote[];
  };
}

export interface AddTrackAction {
  type: 'tracks.add';
  params: {
    name: string;
    instrument: CustomInstrument | string;
    pattern?: CustomTrackPattern | string;
    effects?: string[];
    volumeDb?: number;
    notes?: MelodyNote[];
  };
}

export interface RemoveTrackAction {
  type: 'tracks.remove';
  params: {
    /** Track ID, display name, instrument name, or "all" */
    target: string;
  };
}

export interface SetMixerAction {
  type: 'tracks.set_mixer';
  params: {
    /** Core track ("drums" | "bass" | "harmony" | "lead") or custom track id/name */
    track: string;
    muted?: boolean;
    solo?: boolean;
    volumeDb?: number;
  };
}

export interface GenerateVocalDropAction {
  type: 'vocals.generate_drop';
  params: {
    text: string;
    name?: string;
    style?: string;
    voice?: VocalVoiceName | string;
    bars?: 2 | 4;
    pitchSemitones?: number;
  };
}

export type StudioAction =
  | SetStyleAction
  | SetBpmAction
  | SetProgressionAction
  | GenerateBasslineAction
  | GenerateHarmonyAction
  | VoiceEngineAction
  | SetDrumKitAction
  | TranscribeMelodyAction
  | AddTrackAction
  | RemoveTrackAction
  | SetMixerAction
  | GenerateVocalDropAction;

export interface GeminiCommandResponse {
  summary: string;
  actions: StudioAction[];
  transcript?: string;
  model: string;
  latencyMs: number;
  rawText?: string;
  source: 'gemini-helium' | 'offline-demo';
}

export interface CommandLogEntry {
  id: string;
  timestamp: string;
  input: string;
  inputMode: 'voice' | 'text' | 'hum';
  status: 'pending_api' | 'queued' | 'applied' | 'error';
  targetBar?: number;
  appliedBar?: number;
  model?: string;
  latencyMs?: number;
  summary?: string;
  actions?: StudioAction[];
  rawPayload?: unknown;
  errorCode?: string;
  errorMessage?: string;
  source?: 'gemini-helium' | 'offline-demo';
}

export interface TransportTelemetry {
  isPlaying: boolean;
  bar: number;
  beat: number;
  step: number;
  barProgress: number;
  activeChordIndex: number;
  activeChord: string;
  pendingActionsCount: number;
  pendingForBar: number | null;
}

export interface HealthStatus {
  ok: boolean;
  apiKeyConfigured: boolean;
  model: string;
  message?: string;
}

export const INITIAL_STUDIO_STATE: StudioState = {
  bpm: 122,
  style: 'afro_house',
  drumKit: 'afro_perc',
  chords: ['Am9', 'Fmaj7', 'Dm9', 'Em7'],
  bass: {
    preset: 'analog_sub',
    pattern: 'syncopated_root_fifth',
    vibe: 'afro_bounce',
    cutoffHz: 420,
    resonance: 3.2,
    effects: ['warm_saturation'],
  },
  harmony: {
    preset: 'rhodes',
    voicings: 'house_7th',
    rhythm: 'afro_chords',
    effects: ['chorus', 'reverb'],
  },
  lead: {
    preset: 'bell_synth',
    effects: ['delay', 'reverb'],
    active: true,
    melody: [
      { note: 'E5', beat: 0.5, duration: '8n', velocity: 0.72 },
      { note: 'G5', beat: 1.5, duration: '16n', velocity: 0.65 },
      { note: 'A5', beat: 2.0, duration: '4n', velocity: 0.8 },
      { note: 'G5', beat: 3.5, duration: '8n', velocity: 0.6 },
      { note: 'E5', beat: 4.5, duration: '8n', velocity: 0.7 },
      { note: 'C5', beat: 6.0, duration: '4n', velocity: 0.75 },
      { note: 'D5', beat: 8.5, duration: '8n', velocity: 0.72 },
      { note: 'F5', beat: 9.5, duration: '8n', velocity: 0.68 },
      { note: 'E5', beat: 10.5, duration: '4n', velocity: 0.78 },
      { note: 'B4', beat: 12.5, duration: '8n', velocity: 0.7 },
      { note: 'D5', beat: 14.0, duration: '4n', velocity: 0.74 },
    ],
  },
  masterVolumeDb: -3,
  tracks: {
    drums: { muted: false, solo: false, volumeDb: -1 },
    bass: { muted: false, solo: false, volumeDb: -2 },
    harmony: { muted: false, solo: false, volumeDb: -4 },
    lead: { muted: false, solo: false, volumeDb: -6 },
  },
  customTracks: [],
  vocalTracks: [],
};
