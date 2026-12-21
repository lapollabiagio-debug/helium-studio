import * as Tone from 'tone';
import {
  INITIAL_STUDIO_STATE,
  type BassPreset,
  type BassVibe,
  type CustomInstrument,
  type CustomTrack,
  type CustomTrackPattern,
  type DrumKit,
  type GrooveStyle,
  type HarmonyPreset,
  type HarmonyRhythm,
  type HarmonyVoicing,
  type LeadPreset,
  type MelodyNote,
  type StudioAction,
  type StudioState,
  type TrackId,
  type TransportTelemetry,
  type VocalTrack,
} from '../types/studio';
import {
  DRUM_PATTERNS,
  STYLE_DEFAULTS,
  getBassStepEvent,
  getHarmonyStepEvent,
  isValidToneNote,
  midiToNoteName,
  normalizeDuration,
  parseChordSymbol,
  voiceChord,
} from './musicTheory';

export interface QueuedActionBatch {
  batchId?: string;
  actions: StudioAction[];
  targetBar: number;
  onApplied?: (appliedBar: number) => void;
}

export interface EngineCallbacks {
  onStateChange?: (state: StudioState) => void;
  onTelemetry?: (telemetry: TransportTelemetry) => void;
}

interface CustomTrackNode {
  instrument: CustomInstrument;
  channel: Tone.Channel;
  meter: Tone.Meter;
  poly?: Tone.PolySynth<Tone.Synth>;
  mono?: Tone.MonoSynth;
  perc?: Tone.MembraneSynth;
  shaker?: Tone.NoiseSynth;
  fx: Tone.ToneAudioNode[];
}

interface VocalTrackNode {
  player: Tone.Player;
  hpFilter: Tone.Filter;
  compressor: Tone.Compressor;
  pitchShift: Tone.PitchShift;
  delay: Tone.PingPongDelay;
  reverb: Tone.Reverb;
  channel: Tone.Channel;
  meter: Tone.Meter;
}

const VALID_STYLES: GrooveStyle[] = ['afro_house', 'disco', 'melodic_techno', 'live_drums'];
const VALID_KITS: DrumKit[] = [
  'afro_perc',
  'disco_vintage',
  'techno_punch',
  'acoustic_live',
  '808',
  '909',
];
const VALID_HARMONY_PRESETS: HarmonyPreset[] = ['organ_leslie', 'warm_pad', 'rhodes', 'pluck'];
const VALID_BASS_PRESETS: BassPreset[] = [
  'analog_sub',
  'acid_303',
  'disco_finger',
  'reese_warm',
];
const VALID_LEAD_PRESETS: LeadPreset[] = [
  'analog_lead',
  'bell_synth',
  'flute_synth',
  'acid_lead',
  'organ_lead',
];
const VALID_BASS_VIBES: BassVibe[] = [
  'afro_bounce',
  'disco_octave',
  'rolling_techno',
  'live_groove',
  'syncopated',
  'sub_pulse',
];
const VALID_HARMONY_VOICINGS: HarmonyVoicing[] = [
  'house_7th',
  'jazz_extended',
  'open_triad',
  'tight_stab',
];
const VALID_HARMONY_RHYTHMS: HarmonyRhythm[] = [
  'afro_chords',
  'disco_chop',
  'pad_sustain',
  'organ_comp',
  'offbeat_stab',
  'arpeggio',
];
const VALID_CUSTOM_INSTRUMENTS: CustomInstrument[] = [
  'arpeggiator',
  'strings_pad',
  'funk_guitar',
  'brass_stabs',
  'percussion',
  'counter_melody',
  'vocal_choir',
];
const VALID_CUSTOM_PATTERNS: CustomTrackPattern[] = [
  'arp_up',
  'arp_down',
  'arp_bounce',
  'sustain_swell',
  'funk_16th',
  'offbeat_stabs',
  'poly_perc',
  'melodic_counter',
  'choir_swell',
  'vocal_chops',
];

const CUSTOM_INSTRUMENT_DEFAULTS: Record<
  CustomInstrument,
  { label: string; pattern: CustomTrackPattern; effects: string[]; volumeDb: number }
> = {
  arpeggiator: { label: 'Arpeggiator', pattern: 'arp_up', effects: ['delay', 'reverb'], volumeDb: -7 },
  strings_pad: { label: 'Warm Strings', pattern: 'sustain_swell', effects: ['chorus', 'reverb'], volumeDb: -8 },
  funk_guitar: { label: 'Funk Guitar', pattern: 'funk_16th', effects: ['chorus', 'phaser'], volumeDb: -6 },
  brass_stabs: { label: 'Brass Stabs', pattern: 'offbeat_stabs', effects: ['reverb'], volumeDb: -6 },
  percussion: { label: 'Percussion', pattern: 'poly_perc', effects: ['reverb'], volumeDb: -4 },
  counter_melody: { label: 'Counter Lead', pattern: 'melodic_counter', effects: ['delay', 'reverb'], volumeDb: -7 },
  vocal_choir: { label: 'Vocal Choir', pattern: 'choir_swell', effects: ['formant', 'chorus', 'reverb'], volumeDb: -5 },
};

function cloneState(state: StudioState): StudioState {
  return {
    ...state,
    chords: [...state.chords],
    bass: { ...state.bass, effects: [...state.bass.effects] },
    harmony: { ...state.harmony, effects: [...state.harmony.effects] },
    lead: {
      ...state.lead,
      effects: [...state.lead.effects],
      melody: state.lead.melody.map((n) => ({ ...n })),
    },
    tracks: {
      drums: { ...state.tracks.drums },
      bass: { ...state.tracks.bass },
      harmony: { ...state.tracks.harmony },
      lead: { ...state.tracks.lead },
    },
    customTracks: state.customTracks.map((t) => ({
      ...t,
      effects: [...t.effects],
      ...(t.notes ? { notes: t.notes.map((n) => ({ ...n })) } : {}),
    })),
    vocalTracks: state.vocalTracks.map((v) => ({ ...v })),
  };
}

export class StudioAudioEngine {
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private isPlaying = false;
  private state: StudioState = cloneState(INITIAL_STUDIO_STATE);
  private callbacks: EngineCallbacks = {};
  private customNodes = new Map<string, CustomTrackNode>();
  private vocalNodes = new Map<string, VocalTrackNode>();
  private countInSynth: Tone.MembraneSynth | null = null;

  // Transport clock counters
  private totalSteps = 0;
  private bar = 0;
  private beat = 0;
  private step = 0;
  private stepLoop: Tone.Loop | null = null;

  // Bar-quantized action queue
  private pendingBatches: QueuedActionBatch[] = [];

  // Master bus & analyzers
  private masterGain: Tone.Gain | null = null;
  private masterCompressor: Tone.Compressor | null = null;
  private masterLimiter: Tone.Limiter | null = null;
  private fftAnalyzer: Tone.FFT | null = null;
  private waveformAnalyzer: Tone.Waveform | null = null;

  // Track channels & meters
  private channels: Record<TrackId, Tone.Channel> | null = null;
  private meters: Record<TrackId, Tone.Meter> | null = null;

  // Track 1: Drums
  private kickSynth: Tone.MembraneSynth | null = null;
  private snareNoise: Tone.NoiseSynth | null = null;
  private snareBody: Tone.MembraneSynth | null = null;
  private hatClosed: Tone.MetalSynth | null = null;
  private hatOpen: Tone.MetalSynth | null = null;
  private percSynth: Tone.MembraneSynth | null = null;
  private shakerSynth: Tone.NoiseSynth | null = null;
  private shakerFilter: Tone.Filter | null = null;
  private drumReverb: Tone.Reverb | null = null;

  // Track 2: Bassline
  private bassSynth: Tone.MonoSynth | null = null;
  private bassFilter: Tone.Filter | null = null;
  private bassDistortion: Tone.Distortion | null = null;

  // Track 3: Harmony / Chords
  private harmonySynth: Tone.PolySynth<Tone.FMSynth> | null = null;
  private harmonyFilter: Tone.Filter | null = null;
  private harmonyPhaser: Tone.Phaser | null = null;
  private harmonyRotary: Tone.Tremolo | null = null;
  private harmonyChorus: Tone.Chorus | null = null;
  private harmonyDelay: Tone.FeedbackDelay | null = null;
  private harmonyReverb: Tone.Reverb | null = null;

  // Track 4: Lead / Melody
  private leadSynth: Tone.MonoSynth | null = null;
  private leadPhaser: Tone.Phaser | null = null;
  private leadRotary: Tone.Tremolo | null = null;
  private leadDelay: Tone.PingPongDelay | null = null;
  private leadReverb: Tone.Reverb | null = null;

  public setCallbacks(callbacks: EngineCallbacks): void {
    this.callbacks = callbacks;
  }

  public getState(): StudioState {
    return cloneState(this.state);
  }

  public getTelemetry(): TransportTelemetry {
    const chordCount = Math.max(1, this.state.chords.length);
    const activeChordIndex = this.bar % chordCount;
    const pendingCount = this.pendingBatches.reduce((sum, b) => sum + b.actions.length, 0);
    return {
      isPlaying: this.isPlaying,
      bar: this.bar + 1,
      beat: this.beat + 1,
      step: this.step + 1,
      barProgress: this.step / 16,
      activeChordIndex,
      activeChord: this.state.chords[activeChordIndex] ?? 'Am9',
      pendingActionsCount: pendingCount,
      pendingForBar: this.pendingBatches.length > 0 ? this.bar + 2 : null,
    };
  }

  public getFFTData(): Float32Array {
    if (!this.fftAnalyzer) return new Float32Array(64).fill(-100);
    return this.fftAnalyzer.getValue();
  }

  public getWaveformData(): Float32Array {
    if (!this.waveformAnalyzer) return new Float32Array(256).fill(0);
    return this.waveformAnalyzer.getValue();
  }

  public getTrackLevels(): Record<TrackId, number> {
    if (!this.meters || !this.isPlaying) {
      return { drums: 0, bass: 0, harmony: 0, lead: 0 };
    }
    const toNorm = (val: number | number[]) => {
      const db = Array.isArray(val) ? val[0] : val;
      if (!Number.isFinite(db) || db <= -60) return 0;
      return Math.max(0, Math.min(1, (db + 54) / 54));
    };
    return {
      drums: toNorm(this.meters.drums.getValue()),
      bass: toNorm(this.meters.bass.getValue()),
      harmony: toNorm(this.meters.harmony.getValue()),
      lead: toNorm(this.meters.lead.getValue()),
    };
  }

  public getCustomTrackLevels(): Record<string, number> {
    const out: Record<string, number> = {};
    if (!this.isPlaying) return out;
    this.customNodes.forEach((node, id) => {
      const val = node.meter.getValue();
      const db = Array.isArray(val) ? val[0] : val;
      out[id] = !Number.isFinite(db) || db <= -60 ? 0 : Math.max(0, Math.min(1, (db + 54) / 54));
    });
    return out;
  }

  public getVocalTrackLevels(): Record<string, number> {
    const out: Record<string, number> = {};
    if (!this.isPlaying) return out;
    this.vocalNodes.forEach((node, id) => {
      const val = node.meter.getValue();
      const db = Array.isArray(val) ? val[0] : val;
      out[id] = !Number.isFinite(db) || db <= -60 ? 0 : Math.max(0, Math.min(1, (db + 54) / 54));
    });
    return out;
  }

  public async init(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) {
      await this.initPromise;
      return;
    }

    this.initPromise = this.initInternal();
    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  private async initInternal(): Promise<void> {
    await Tone.start();

    // Master bus: Gain -> Compressor -> Limiter -> Analyzers & Destination
    this.masterGain = new Tone.Gain(Tone.dbToGain(this.state.masterVolumeDb));
    this.masterCompressor = new Tone.Compressor({
      threshold: -14,
      ratio: 3.5,
      attack: 0.008,
      release: 0.16,
    });
    this.masterLimiter = new Tone.Limiter(-1.2);
    this.fftAnalyzer = new Tone.FFT({ size: 64, smoothing: 0.82 });
    this.waveformAnalyzer = new Tone.Waveform(256);

    this.masterGain.chain(this.masterCompressor, this.masterLimiter, Tone.getDestination());
    this.masterLimiter.connect(this.fftAnalyzer);
    this.masterLimiter.connect(this.waveformAnalyzer);

    // 4 Track Channels + Meters
    this.channels = {
      drums: new Tone.Channel({ volume: this.state.tracks.drums.volumeDb }),
      bass: new Tone.Channel({ volume: this.state.tracks.bass.volumeDb }),
      harmony: new Tone.Channel({ volume: this.state.tracks.harmony.volumeDb }),
      lead: new Tone.Channel({ volume: this.state.tracks.lead.volumeDb }),
    };

    this.meters = {
      drums: new Tone.Meter({ smoothing: 0.78 }),
      bass: new Tone.Meter({ smoothing: 0.78 }),
      harmony: new Tone.Meter({ smoothing: 0.78 }),
      lead: new Tone.Meter({ smoothing: 0.78 }),
    };

    (Object.keys(this.channels) as TrackId[]).forEach((track) => {
      this.channels![track].connect(this.masterGain!);
      this.channels![track].connect(this.meters![track]);
    });

    // --- Track 1: Drums ---
    this.drumReverb = new Tone.Reverb({ decay: 1.1, wet: 0.14 });
    this.drumReverb.connect(this.channels.drums);

    this.kickSynth = new Tone.MembraneSynth({
      pitchDecay: 0.045,
      octaves: 5.5,
      oscillator: { type: 'sine' },
      envelope: { attack: 0.002, decay: 0.28, sustain: 0.01, release: 0.25 },
    }).connect(this.channels.drums);

    this.snareNoise = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.002, decay: 0.15, sustain: 0 },
    }).connect(this.drumReverb);

    this.snareBody = new Tone.MembraneSynth({
      pitchDecay: 0.02,
      octaves: 2.5,
      envelope: { attack: 0.001, decay: 0.11, sustain: 0, release: 0.08 },
      volume: -6,
    }).connect(this.drumReverb);

    this.hatClosed = new Tone.MetalSynth({
      envelope: { attack: 0.001, decay: 0.055, release: 0.02 },
      harmonicity: 5.1,
      modulationIndex: 28,
      resonance: 3800,
      octaves: 1.4,
      volume: -14,
    }).connect(this.channels.drums);

    this.hatOpen = new Tone.MetalSynth({
      envelope: { attack: 0.002, decay: 0.26, release: 0.08 },
      harmonicity: 5.1,
      modulationIndex: 32,
      resonance: 4200,
      octaves: 1.5,
      volume: -13,
    }).connect(this.drumReverb);

    this.percSynth = new Tone.MembraneSynth({
      pitchDecay: 0.025,
      octaves: 2.8,
      oscillator: { type: 'triangle' },
      envelope: { attack: 0.002, decay: 0.14, sustain: 0, release: 0.1 },
      volume: -7,
    }).connect(this.drumReverb);

    this.shakerFilter = new Tone.Filter({ type: 'bandpass', frequency: 6500, Q: 1.8 }).connect(
      this.channels.drums,
    );
    this.shakerSynth = new Tone.NoiseSynth({
      noise: { type: 'pink' },
      envelope: { attack: 0.005, decay: 0.045, sustain: 0 },
      volume: -15,
    }).connect(this.shakerFilter);

    // --- Track 2: Bassline ---
    this.bassFilter = new Tone.Filter({
      type: 'lowpass',
      frequency: this.state.bass.cutoffHz,
      Q: this.state.bass.resonance,
      rolloff: -24,
    });
    this.bassDistortion = new Tone.Distortion({ distortion: 0.12, wet: 0.22 });
    this.bassSynth = new Tone.MonoSynth({
      oscillator: { type: 'sawtooth' },
      envelope: { attack: 0.006, decay: 0.18, sustain: 0.45, release: 0.12 },
      filter: { Q: 2, type: 'lowpass', rolloff: -24 },
      filterEnvelope: {
        attack: 0.005,
        decay: 0.16,
        sustain: 0.3,
        release: 0.2,
        baseFrequency: 110,
        octaves: 2.6,
      },
      volume: -4,
    });
    this.bassSynth.chain(this.bassFilter, this.bassDistortion, this.channels.bass);

    // --- Track 3: Harmony / Chords ---
    this.harmonyFilter = new Tone.Filter({ type: 'lowpass', frequency: 3400, Q: 0.8 });
    this.harmonyPhaser = new Tone.Phaser({
      frequency: 0.65,
      octaves: 3,
      stages: 10,
      Q: 8,
      baseFrequency: 350,
      wet: 0,
    });
    this.harmonyRotary = new Tone.Tremolo({ frequency: 5.8, depth: 0.65, spread: 180, wet: 0 }).start();
    this.harmonyChorus = new Tone.Chorus({ frequency: 1.8, delayTime: 3.5, depth: 0.45, wet: 0.25 }).start();
    this.harmonyDelay = new Tone.FeedbackDelay({ delayTime: '8n.', feedback: 0.28, wet: 0 });
    this.harmonyReverb = new Tone.Reverb({ decay: 2.2, wet: 0.28 });

    this.harmonySynth = new Tone.PolySynth(Tone.FMSynth, {
      harmonicity: 2,
      modulationIndex: 1.8,
      oscillator: { type: 'sine' },
      envelope: { attack: 0.02, decay: 0.35, sustain: 0.55, release: 0.8 },
      modulation: { type: 'triangle' },
      modulationEnvelope: { attack: 0.01, decay: 0.25, sustain: 0.2, release: 0.4 },
      volume: -9,
    });
    this.harmonySynth.maxPolyphony = 10;
    this.harmonySynth.chain(
      this.harmonyFilter,
      this.harmonyPhaser,
      this.harmonyRotary,
      this.harmonyChorus,
      this.harmonyDelay,
      this.harmonyReverb,
      this.channels.harmony,
    );

    // --- Track 4: Lead / Melody ---
    this.leadPhaser = new Tone.Phaser({
      frequency: 0.7,
      octaves: 2.8,
      stages: 8,
      Q: 6,
      baseFrequency: 380,
      wet: 0,
    });
    this.leadRotary = new Tone.Tremolo({ frequency: 6.0, depth: 0.62, spread: 180, wet: 0 }).start();
    this.leadDelay = new Tone.PingPongDelay({ delayTime: '8n.', feedback: 0.32, wet: 0.26 });
    this.leadReverb = new Tone.Reverb({ decay: 2.4, wet: 0.28 });
    this.leadSynth = new Tone.MonoSynth({
      oscillator: { type: 'triangle' },
      envelope: { attack: 0.01, decay: 0.22, sustain: 0.4, release: 0.45 },
      filter: { Q: 2, type: 'lowpass', rolloff: -12 },
      filterEnvelope: {
        attack: 0.01,
        decay: 0.25,
        sustain: 0.4,
        release: 0.4,
        baseFrequency: 600,
        octaves: 2.4,
      },
      volume: -8,
    });
    this.leadSynth.chain(
      this.leadPhaser,
      this.leadRotary,
      this.leadDelay,
      this.leadReverb,
      this.channels.lead,
    );

    // Subtle studio count-in click for Live Vocal Loop Recorder
    this.countInSynth = new Tone.MembraneSynth({
      pitchDecay: 0.012,
      octaves: 1.5,
      oscillator: { type: 'sine' },
      envelope: { attack: 0.001, decay: 0.05, sustain: 0, release: 0.02 },
      volume: -10,
    }).toDestination();

    // Apply initial presets and transport settings
    const transport = Tone.getTransport();
    transport.bpm.value = this.state.bpm;
    transport.swing = DRUM_PATTERNS[this.state.style].swing;
    transport.swingSubdivision = '16n';

    this.applyDrumKitVoice(this.state.drumKit);
    this.applyBassVoice(this.state.bass.preset, this.state.bass.effects);
    this.applyHarmonyVoice(this.state.harmony.preset, this.state.harmony.effects);
    this.applyLeadVoice(this.state.lead.preset, this.state.lead.effects);

    // Mount any custom tracks that were added before Play was pressed
    for (const track of this.state.customTracks) {
      this.mountCustomTrackNode(track);
    }
    this.applyMixerState();

    // Wait for reverb impulse responses (with fallback timeout so playback never stalls)
    await Promise.race([
      Promise.all([this.drumReverb.ready, this.harmonyReverb.ready, this.leadReverb.ready]),
      new Promise<void>((resolve) => setTimeout(resolve, 1200)),
    ]);

    // Master 16th-note step loop
    this.stepLoop = new Tone.Loop((time) => {
      this.onSixteenthStep(time);
    }, '16n');

    this.initialized = true;
  }

  public async play(): Promise<void> {
    if (!this.initialized) {
      await this.init();
    } else if (Tone.getContext().state !== 'running') {
      await Tone.start();
    }

    if (this.isPlaying) return;

    this.totalSteps = 0;
    this.bar = 0;
    this.beat = 0;
    this.step = 0;

    const transport = Tone.getTransport();
    transport.stop();
    transport.position = 0;
    transport.bpm.value = this.state.bpm;

    this.stepLoop?.start(0);
    transport.start('+0.04');
    this.isPlaying = true;
    this.emitTelemetry();
  }

  public stop(): void {
    if (!this.initialized) return;
    this.isPlaying = false;
    const transport = Tone.getTransport();
    this.stepLoop?.stop();
    transport.stop();
    transport.position = 0;
    Tone.getDraw().cancel(0);
    this.harmonySynth?.releaseAll();
    this.customNodes.forEach((node) => node.poly?.releaseAll());
    this.vocalNodes.forEach((node) => {
      try {
        node.player.stop();
      } catch {
        // Ignore if already stopped
      }
    });
    this.totalSteps = 0;
    this.bar = 0;
    this.beat = 0;
    this.step = 0;

    // Flush any queued actions immediately once stopped so UI stays in sync
    if (this.pendingBatches.length > 0) {
      this.flushPendingBatches();
    }
    this.emitTelemetry();
  }

  /**
   * Queues actions to be applied cleanly on the next bar boundary while playing,
   * or applies them immediately when transport is stopped.
   * Returns the bar number on which they will apply (or were applied).
   */
  public queueActions(
    actions: StudioAction[],
    onApplied?: (appliedBar: number) => void,
  ): { quantized: boolean; targetBar: number } {
    if (!actions.length) {
      return { quantized: false, targetBar: this.bar + 1 };
    }

    if (!this.isPlaying) {
      this.applyActionsImmediate(actions);
      onApplied?.(this.bar + 1);
      return { quantized: false, targetBar: this.bar + 1 };
    }

    const targetBar = this.bar + 2; // 1-indexed next bar
    this.pendingBatches.push({
      actions,
      targetBar,
      onApplied,
    });
    this.emitTelemetry();
    return { quantized: true, targetBar };
  }

  private voiceDucking = false;

  /**
   * Direct real-time mixer & synth parameter updates (no bar delay needed for faders/mute/solo/cutoff)
   */
  public setMasterVolume(volumeDb: number): void {
    this.state.masterVolumeDb = Math.max(-48, Math.min(6, volumeDb));
    this.applyMasterGain();
    this.emitState();
  }

  public setVoiceDucking(ducked: boolean): void {
    this.voiceDucking = ducked;
    this.applyMasterGain();
  }

  private applyMasterGain(): void {
    if (!this.masterGain) return;
    const effectiveDb = this.voiceDucking
      ? Math.max(-48, this.state.masterVolumeDb - 12)
      : this.state.masterVolumeDb;
    this.masterGain.gain.rampTo(Tone.dbToGain(effectiveDb), 0.08);
  }

  public setTrackMute(track: TrackId, muted: boolean): void {
    this.state.tracks[track].muted = muted;
    this.applyMixerState();
    this.emitState();
  }

  public setTrackSolo(track: TrackId, solo: boolean): void {
    this.state.tracks[track].solo = solo;
    this.applyMixerState();
    this.emitState();
  }

  public setTrackVolume(track: TrackId, volumeDb: number): void {
    this.state.tracks[track].volumeDb = Math.max(-36, Math.min(6, volumeDb));
    this.applyMixerState();
    this.emitState();
  }

  public setBassFilter(cutoffHz: number, resonance: number): void {
    this.state.bass.cutoffHz = Math.max(80, Math.min(4800, cutoffHz));
    this.state.bass.resonance = Math.max(0.5, Math.min(14, resonance));
    if (this.bassFilter) {
      this.bassFilter.frequency.rampTo(this.state.bass.cutoffHz, 0.06);
      this.bassFilter.Q.rampTo(this.state.bass.resonance, 0.06);
    }
    this.emitState();
  }

  public setLeadActive(active: boolean): void {
    this.state.lead.active = active;
    this.emitState();
  }

  public setCustomTrackMute(id: string, muted: boolean): void {
    const t = this.state.customTracks.find((c) => c.id === id);
    if (!t) return;
    t.muted = muted;
    this.applyMixerState();
    this.emitState();
  }

  public setCustomTrackSolo(id: string, solo: boolean): void {
    const t = this.state.customTracks.find((c) => c.id === id);
    if (!t) return;
    t.solo = solo;
    this.applyMixerState();
    this.emitState();
  }

  public setCustomTrackVolume(id: string, volumeDb: number): void {
    const t = this.state.customTracks.find((c) => c.id === id);
    if (!t) return;
    t.volumeDb = Math.max(-36, Math.min(6, volumeDb));
    this.applyMixerState();
    this.emitState();
  }

  public setCustomTrackPattern(id: string, pattern: CustomTrackPattern): void {
    const t = this.state.customTracks.find((c) => c.id === id);
    if (!t) return;
    t.pattern = pattern;
    this.emitState();
  }

  public async playCountInClick(isDownbeat: boolean): Promise<void> {
    if (!this.initialized) {
      await this.init();
    } else if (Tone.getContext().state !== 'running') {
      await Tone.start();
    }
    try {
      this.countInSynth?.triggerAttackRelease(isDownbeat ? 'G5' : 'C5', '32n', Tone.now(), isDownbeat ? 0.7 : 0.45);
    } catch {
      // Ignore transient click warning
    }
  }

  public async addVocalTrackFromAudioBuffer(
    audioBuffer: AudioBuffer,
    meta: {
      name: string;
      source: 'recorded' | 'tts';
      bars: 2 | 4;
      phrase?: string;
      voice?: string;
      pitchSemitones?: number;
      volumeDb?: number;
    },
  ): Promise<VocalTrack> {
    if (!this.initialized) {
      await this.init();
    } else if (Tone.getContext().state !== 'running') {
      await Tone.start();
    }

    // Limit to 4 concurrent vocal audio tracks; replace oldest if full
    if (this.state.vocalTracks.length >= 4) {
      const oldest = this.state.vocalTracks.shift();
      if (oldest) this.disposeVocalTrackNode(oldest.id);
    }

    const pitchSemitones = Math.max(-12, Math.min(12, Math.round(meta.pitchSemitones ?? 0)));
    const volumeDb = Math.max(-30, Math.min(6, Math.round(meta.volumeDb ?? -1)));
    const track: VocalTrack = {
      id: `vocal-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: meta.name.trim() || (meta.source === 'recorded' ? 'Live Vocal' : 'AI Vocal'),
      source: meta.source,
      bars: meta.bars,
      ...(meta.phrase ? { phrase: meta.phrase } : {}),
      ...(meta.voice ? { voice: meta.voice } : {}),
      pitchSemitones,
      fxWet: true,
      muted: false,
      solo: false,
      volumeDb,
      durationSec: Number(audioBuffer.duration.toFixed(2)),
    };

    const toneBuf = new Tone.ToneAudioBuffer(audioBuffer);
    const player = new Tone.Player({
      url: toneBuf,
      loop: false,
      fadeIn: 0.015,
      fadeOut: 0.04,
    });
    const hpFilter = new Tone.Filter({ type: 'highpass', frequency: 120, rolloff: -12 });
    const compressor = new Tone.Compressor({
      threshold: -18,
      ratio: 4,
      attack: 0.008,
      release: 0.14,
    });
    const pitchShift = new Tone.PitchShift({
      pitch: pitchSemitones,
      windowSize: 0.08,
      wet: 1,
    });
    const delay = new Tone.PingPongDelay({
      delayTime: '8n.',
      feedback: 0.26,
      wet: 0.22,
    });
    const reverb = new Tone.Reverb({ decay: 2.6, wet: 0.34 });
    const channel = new Tone.Channel({ volume: volumeDb });
    const meter = new Tone.Meter({ smoothing: 0.78 });

    player.chain(hpFilter, compressor, pitchShift, delay, reverb, channel, this.masterGain!);
    channel.connect(meter);

    await Promise.race([reverb.ready, new Promise<void>((resolve) => setTimeout(resolve, 800))]);

    this.vocalNodes.set(track.id, {
      player,
      hpFilter,
      compressor,
      pitchShift,
      delay,
      reverb,
      channel,
      meter,
    });
    this.state.vocalTracks.push(track);
    this.applyMixerState();
    this.emitState();

    // Preview once immediately if transport is stopped so the user hears their new vocal right away
    if (!this.isPlaying) {
      try {
        player.start(Tone.now() + 0.03);
      } catch {
        // Ignore preview error
      }
    }

    return { ...track };
  }

  public async addVocalTrackFromBase64(
    audioBase64: string,
    meta: {
      name: string;
      source: 'recorded' | 'tts';
      bars: 2 | 4;
      phrase?: string;
      voice?: string;
      pitchSemitones?: number;
      volumeDb?: number;
    },
  ): Promise<VocalTrack> {
    if (!this.initialized) {
      await this.init();
    }
    const binary = atob(audioBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const rawCtx = Tone.getContext().rawContext;
    const decoded = await rawCtx.decodeAudioData(bytes.buffer.slice(0));
    return this.addVocalTrackFromAudioBuffer(decoded, meta);
  }

  public setVocalTrackMute(id: string, muted: boolean): void {
    const v = this.state.vocalTracks.find((t) => t.id === id);
    if (!v) return;
    v.muted = muted;
    this.applyMixerState();
    this.emitState();
  }

  public setVocalTrackSolo(id: string, solo: boolean): void {
    const v = this.state.vocalTracks.find((t) => t.id === id);
    if (!v) return;
    v.solo = solo;
    this.applyMixerState();
    this.emitState();
  }

  public setVocalTrackVolume(id: string, volumeDb: number): void {
    const v = this.state.vocalTracks.find((t) => t.id === id);
    if (!v) return;
    v.volumeDb = Math.max(-30, Math.min(6, volumeDb));
    this.applyMixerState();
    this.emitState();
  }

  public setVocalTrackPitch(id: string, semitones: number): void {
    const v = this.state.vocalTracks.find((t) => t.id === id);
    if (!v) return;
    v.pitchSemitones = Math.max(-12, Math.min(12, Math.round(semitones)));
    const node = this.vocalNodes.get(id);
    if (node) {
      node.pitchShift.pitch = v.pitchSemitones;
    }
    this.emitState();
  }

  public setVocalTrackFxWet(id: string, fxWet: boolean): void {
    const v = this.state.vocalTracks.find((t) => t.id === id);
    if (!v) return;
    v.fxWet = fxWet;
    const node = this.vocalNodes.get(id);
    if (node) {
      node.delay.wet.rampTo(fxWet ? 0.22 : 0, 0.08);
      node.reverb.wet.rampTo(fxWet ? 0.34 : 0.04, 0.08);
    }
    this.emitState();
  }

  public removeVocalTrack(id: string): void {
    const idx = this.state.vocalTracks.findIndex((t) => t.id === id);
    if (idx < 0) return;
    this.state.vocalTracks.splice(idx, 1);
    this.disposeVocalTrackNode(id);
    this.applyMixerState();
    this.emitState();
  }

  public dispose(): void {
    this.stop();
    this.stepLoop?.dispose();
    this.kickSynth?.dispose();
    this.snareNoise?.dispose();
    this.snareBody?.dispose();
    this.hatClosed?.dispose();
    this.hatOpen?.dispose();
    this.percSynth?.dispose();
    this.shakerSynth?.dispose();
    this.shakerFilter?.dispose();
    this.drumReverb?.dispose();
    this.bassSynth?.dispose();
    this.bassFilter?.dispose();
    this.bassDistortion?.dispose();
    this.harmonySynth?.dispose();
    this.harmonyFilter?.dispose();
    this.harmonyPhaser?.dispose();
    this.harmonyRotary?.dispose();
    this.harmonyChorus?.dispose();
    this.harmonyDelay?.dispose();
    this.harmonyReverb?.dispose();
    this.leadSynth?.dispose();
    this.leadPhaser?.dispose();
    this.leadRotary?.dispose();
    this.leadDelay?.dispose();
    this.leadReverb?.dispose();
    this.countInSynth?.dispose();
    this.customNodes.forEach((_, id) => this.disposeCustomTrackNode(id));
    this.vocalNodes.forEach((_, id) => this.disposeVocalTrackNode(id));
    if (this.channels) {
      Object.values(this.channels).forEach((ch) => ch.dispose());
    }
    if (this.meters) {
      Object.values(this.meters).forEach((m) => m.dispose());
    }
    this.masterGain?.dispose();
    this.masterCompressor?.dispose();
    this.masterLimiter?.dispose();
    this.fftAnalyzer?.dispose();
    this.waveformAnalyzer?.dispose();
    this.initialized = false;
  }

  // --- Internal Sequencer Clock ---

  private onSixteenthStep(time: number): void {
    const currentStep = this.totalSteps % 16;
    const currentBar = Math.floor(this.totalSteps / 16);
    const currentBeat = Math.floor(currentStep / 4);

    this.bar = currentBar;
    this.beat = currentBeat;
    this.step = currentStep;

    // Apply queued Gemini Helium / UI changes atomically on exact bar downbeats!
    if (currentStep === 0 && this.pendingBatches.length > 0) {
      this.flushPendingBatches();
    }

    const chords = this.state.chords.length > 0 ? this.state.chords : ['Am9'];
    const activeChordSymbol = chords[currentBar % chords.length];
    const parsedChord = parseChordSymbol(activeChordSymbol);

    try {
      this.triggerDrums(time, currentStep);
    } catch (err) {
      console.warn('[Helium Studio] Drum trigger warning:', err);
    }
    try {
      this.triggerBass(time, currentStep, parsedChord);
    } catch (err) {
      console.warn('[Helium Studio] Bass trigger warning:', err);
    }
    try {
      this.triggerHarmony(time, currentStep, activeChordSymbol);
    } catch (err) {
      console.warn('[Helium Studio] Harmony trigger warning:', err);
    }
    try {
      this.triggerLead(time, currentBar, currentStep);
    } catch (err) {
      console.warn('[Helium Studio] Lead trigger warning:', err);
    }
    try {
      this.triggerCustomTracks(time, currentBar, currentStep, activeChordSymbol);
    } catch (err) {
      console.warn('[Helium Studio] Custom track trigger warning:', err);
    }
    try {
      this.triggerVocalTracks(time, currentBar, currentStep);
    } catch (err) {
      console.warn('[Helium Studio] Vocal track trigger warning:', err);
    }

    // Sync UI telemetry on Tone.Draw so React updates align with audio clock
    const snapshot = this.getTelemetry();
    Tone.getDraw().schedule(() => {
      if (!this.isPlaying) return;
      this.callbacks.onTelemetry?.(snapshot);
    }, time);

    this.totalSteps += 1;
  }

  private flushPendingBatches(): void {
    const batches = this.pendingBatches.splice(0, this.pendingBatches.length);
    const allActions = batches.flatMap((b) => b.actions);
    if (allActions.length > 0) {
      this.applyActionsImmediate(allActions);
    }
    const appliedBar = this.bar + 1;
    batches.forEach((b) => {
      if (b.onApplied) {
        Tone.getDraw().schedule(() => b.onApplied?.(appliedBar), Tone.now());
      }
    });
  }

  private applyActionsImmediate(actions: StudioAction[]): void {
    let drumKitDirty = false;
    let bassVoiceDirty = false;
    let harmonyVoiceDirty = false;
    let leadVoiceDirty = false;

    for (const action of actions) {
      switch (action.type) {
        case 'compose.set_style': {
          const style = this.resolveStyle(action.params.style);
          this.state.style = style;
          const defaults = STYLE_DEFAULTS[style];
          this.state.drumKit = defaults.drumKit;
          this.state.bass.vibe = defaults.bassVibe;
          this.state.harmony.rhythm = defaults.harmonyRhythm;
          if (this.initialized) {
            Tone.getTransport().swing = DRUM_PATTERNS[style].swing;
          }
          drumKitDirty = true;
          break;
        }
        case 'compose.set_bpm': {
          const bpm = Math.max(60, Math.min(180, Math.round(Number(action.params.bpm) || 122)));
          this.state.bpm = bpm;
          if (this.initialized) {
            Tone.getTransport().bpm.rampTo(bpm, 0.12);
          }
          break;
        }
        case 'compose.set_progression': {
          const validChords = (action.params.chords || [])
            .map((c) => String(c).trim())
            .filter((c) => c.length > 0)
            .slice(0, 8);
          if (validChords.length > 0) {
            this.state.chords = validChords;
          }
          break;
        }
        case 'compose.generate_bassline': {
          if (action.params.pattern) {
            this.state.bass.pattern = String(action.params.pattern);
          }
          if (action.params.vibe) {
            this.state.bass.vibe = this.resolveBassVibe(String(action.params.vibe));
          }
          break;
        }
        case 'compose.generate_harmony': {
          if (action.params.voicings) {
            this.state.harmony.voicings = this.resolveHarmonyVoicing(String(action.params.voicings));
          }
          if (action.params.rhythm) {
            this.state.harmony.rhythm = this.resolveHarmonyRhythm(String(action.params.rhythm));
          }
          break;
        }
        case 'voice_engine': {
          const track = action.params.track;
          const preset = String(action.params.preset || '');
          const effects = Array.isArray(action.params.effects)
            ? action.params.effects.map((e) => String(e).toLowerCase())
            : [];

          if (track === 'harmony') {
            this.state.harmony.preset = this.resolveHarmonyPreset(preset);
            this.state.harmony.effects = effects;
            harmonyVoiceDirty = true;
          } else if (track === 'bass') {
            this.state.bass.preset = this.resolveBassPreset(preset);
            this.state.bass.effects = effects;
            bassVoiceDirty = true;
          } else if (track === 'lead') {
            this.state.lead.preset = this.resolveLeadPreset(preset);
            this.state.lead.effects = effects;
            leadVoiceDirty = true;
          } else if (track === 'drums') {
            this.state.drumKit = this.resolveDrumKit(preset);
            drumKitDirty = true;
          }
          break;
        }
        case 'drums.set_kit': {
          this.state.drumKit = this.resolveDrumKit(String(action.params.kit || ''));
          drumKitDirty = true;
          break;
        }
        case 'transcribe_melody': {
          const sanitized: MelodyNote[] = (action.params.notes || [])
            .filter((n) => n && typeof n.note === 'string' && isValidToneNote(n.note))
            .map((n) => ({
              note: n.note.trim().replace(/^([a-g])/, (c) => c.toUpperCase()),
              beat: Math.max(0, Number(n.beat) || 0),
              duration: normalizeDuration(n.duration ?? '8n'),
              velocity: typeof n.velocity === 'number' ? Math.max(0.2, Math.min(1, n.velocity)) : 0.78,
            }));
          if (sanitized.length > 0) {
            this.state.lead.melody = sanitized;
            this.state.lead.active = true;
            this.state.tracks.lead.muted = false;
            this.applyMixerState();
          }
          break;
        }
        case 'tracks.add': {
          const instrument = this.resolveCustomInstrument(String(action.params.instrument || ''));
          const defaults = CUSTOM_INSTRUMENT_DEFAULTS[instrument];
          const pattern = action.params.pattern
            ? this.resolveCustomPattern(String(action.params.pattern), defaults.pattern)
            : defaults.pattern;
          const name = String(action.params.name || defaults.label).trim() || defaults.label;
          const effects =
            Array.isArray(action.params.effects) && action.params.effects.length > 0
              ? action.params.effects.map((e) => String(e).toLowerCase())
              : [...defaults.effects];
          const volumeDb =
            typeof action.params.volumeDb === 'number' && Number.isFinite(action.params.volumeDb)
              ? Math.max(-30, Math.min(6, Math.round(action.params.volumeDb)))
              : defaults.volumeDb;
          const notes: MelodyNote[] | undefined = Array.isArray(action.params.notes)
            ? action.params.notes
                .filter((n) => n && typeof n.note === 'string' && isValidToneNote(n.note))
                .map((n) => ({
                  note: n.note.trim().replace(/^([a-g])/, (c) => c.toUpperCase()),
                  beat: Math.max(0, Number(n.beat) || 0),
                  duration: normalizeDuration(n.duration ?? '8n'),
                  velocity:
                    typeof n.velocity === 'number' ? Math.max(0.2, Math.min(1, n.velocity)) : 0.72,
                }))
            : undefined;

          // Update in place if same track name exists, else append up to 6 custom tracks
          const existing = this.state.customTracks.find(
            (t) => t.name.toLowerCase() === name.toLowerCase(),
          );
          if (existing) {
            existing.instrument = instrument;
            existing.pattern = pattern;
            existing.effects = effects;
            existing.volumeDb = volumeDb;
            existing.muted = false;
            if (notes && notes.length > 0) existing.notes = notes;
            if (this.initialized) {
              this.mountCustomTrackNode(existing);
            }
          } else if (this.state.customTracks.length < 6) {
            const newTrack: CustomTrack = {
              id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              name,
              instrument,
              pattern,
              effects,
              muted: false,
              solo: false,
              volumeDb,
              ...(notes && notes.length > 0 ? { notes } : {}),
            };
            this.state.customTracks.push(newTrack);
            if (this.initialized) {
              this.mountCustomTrackNode(newTrack);
            }
          }
          this.applyMixerState();
          break;
        }
        case 'tracks.remove': {
          const target = String(action.params.target || '').trim().toLowerCase();
          if (!target) break;
          if (target === 'all' || target === 'custom') {
            this.state.customTracks.forEach((t) => this.disposeCustomTrackNode(t.id));
            this.state.customTracks = [];
            if (target === 'all') {
              this.state.vocalTracks.forEach((v) => this.disposeVocalTrackNode(v.id));
              this.state.vocalTracks = [];
            }
          } else {
            const matchIdx = this.state.customTracks.findIndex(
              (t) =>
                t.id.toLowerCase() === target ||
                t.name.toLowerCase().includes(target) ||
                t.instrument.toLowerCase().includes(target) ||
                target.includes(t.name.toLowerCase()) ||
                target.includes(t.instrument.toLowerCase().split('_')[0]),
            );
            if (matchIdx >= 0) {
              const [removed] = this.state.customTracks.splice(matchIdx, 1);
              this.disposeCustomTrackNode(removed.id);
            } else {
              const vocalIdx = this.state.vocalTracks.findIndex(
                (v) =>
                  v.id.toLowerCase() === target ||
                  v.name.toLowerCase().includes(target) ||
                  target.includes('vocal') ||
                  target.includes('voice') ||
                  (v.phrase && v.phrase.toLowerCase().includes(target)),
              );
              if (vocalIdx >= 0) {
                const [removedVocal] = this.state.vocalTracks.splice(vocalIdx, 1);
                this.disposeVocalTrackNode(removedVocal.id);
              }
            }
          }
          this.applyMixerState();
          break;
        }
        case 'tracks.set_mixer': {
          const target = String(action.params.track || '').trim().toLowerCase();
          const coreId: TrackId | null =
            target === 'drums' || target.includes('drum')
              ? 'drums'
              : target === 'bass' || target.includes('bass')
                ? 'bass'
                : target === 'harmony' || target.includes('chord') || target.includes('key')
                  ? 'harmony'
                  : target === 'lead' || target.includes('melody')
                    ? 'lead'
                    : null;

          if (coreId) {
            if (typeof action.params.muted === 'boolean') {
              this.state.tracks[coreId].muted = action.params.muted;
            }
            if (typeof action.params.solo === 'boolean') {
              this.state.tracks[coreId].solo = action.params.solo;
            }
            if (typeof action.params.volumeDb === 'number' && Number.isFinite(action.params.volumeDb)) {
              this.state.tracks[coreId].volumeDb = Math.max(-36, Math.min(6, action.params.volumeDb));
            }
          } else {
            const custom = this.state.customTracks.find(
              (t) =>
                t.id.toLowerCase() === target ||
                t.name.toLowerCase().includes(target) ||
                t.instrument.toLowerCase().includes(target),
            );
            if (custom) {
              if (typeof action.params.muted === 'boolean') custom.muted = action.params.muted;
              if (typeof action.params.solo === 'boolean') custom.solo = action.params.solo;
              if (typeof action.params.volumeDb === 'number' && Number.isFinite(action.params.volumeDb)) {
                custom.volumeDb = Math.max(-36, Math.min(6, action.params.volumeDb));
              }
            } else {
              const vocal = this.state.vocalTracks.find(
                (v) =>
                  v.id.toLowerCase() === target ||
                  v.name.toLowerCase().includes(target) ||
                  target.includes('vocal') ||
                  target.includes('voice'),
              );
              if (vocal) {
                if (typeof action.params.muted === 'boolean') vocal.muted = action.params.muted;
                if (typeof action.params.solo === 'boolean') vocal.solo = action.params.solo;
                if (typeof action.params.volumeDb === 'number' && Number.isFinite(action.params.volumeDb)) {
                  vocal.volumeDb = Math.max(-30, Math.min(6, action.params.volumeDb));
                }
              }
            }
          }
          this.applyMixerState();
          break;
        }
      }
    }

    if (this.initialized) {
      if (drumKitDirty) this.applyDrumKitVoice(this.state.drumKit);
      if (bassVoiceDirty) this.applyBassVoice(this.state.bass.preset, this.state.bass.effects);
      if (harmonyVoiceDirty) {
        this.applyHarmonyVoice(this.state.harmony.preset, this.state.harmony.effects);
      }
      if (leadVoiceDirty) this.applyLeadVoice(this.state.lead.preset, this.state.lead.effects);
    }

    this.emitState();
  }

  // --- Track Triggering ---

  private triggerDrums(time: number, step: number): void {
    const pattern = DRUM_PATTERNS[this.state.style];

    const kickVel = pattern.kick[step];
    if (kickVel > 0 && this.kickSynth) {
      const pitch =
        this.state.drumKit === '808'
          ? 'C1'
          : this.state.drumKit === 'acoustic_live'
            ? 'E1'
            : 'D1';
      this.kickSynth.triggerAttackRelease(pitch, '8n', time, kickVel);
    }

    const snareVel = pattern.snare[step];
    if (snareVel > 0) {
      this.snareNoise?.triggerAttackRelease('16n', time, snareVel * 0.85);
      this.snareBody?.triggerAttackRelease(
        this.state.drumKit === 'acoustic_live' ? 'G2' : 'E2',
        '32n',
        time,
        snareVel * 0.75,
      );
    }

    const hatClosedVel = pattern.hatClosed[step];
    if (hatClosedVel > 0 && this.hatClosed) {
      this.hatClosed.triggerAttackRelease(240, '32n', time, hatClosedVel * 0.5);
    }

    const hatOpenVel = pattern.hatOpen[step];
    if (hatOpenVel > 0 && this.hatOpen) {
      this.hatOpen.triggerAttackRelease(280, '8n', time, hatOpenVel * 0.55);
    }

    const percVel = pattern.perc[step];
    if (percVel > 0 && this.percSynth) {
      const percNote = step % 3 === 0 ? 'G3' : step % 2 === 0 ? 'D3' : 'A3';
      this.percSynth.triggerAttackRelease(percNote, '16n', time, percVel * 0.72);
    }

    const shakerVel = pattern.shaker[step];
    if (shakerVel > 0 && this.shakerSynth) {
      this.shakerSynth.triggerAttackRelease('32n', time, shakerVel * 0.55);
    }
  }

  private triggerBass(time: number, step: number, chord: ReturnType<typeof parseChordSymbol>): void {
    if (!this.bassSynth) return;
    const ev = getBassStepEvent(step, chord, this.state.bass.vibe);
    if (!ev) return;

    const noteMidi = chord.bassMidi + ev.semitoneOffset + ev.octaveShift * 12;
    const noteName = midiToNoteName(noteMidi);
    this.bassSynth.triggerAttackRelease(noteName, ev.duration, time, ev.velocity);
  }

  private triggerHarmony(time: number, step: number, chordSymbol: string): void {
    if (!this.harmonySynth) return;
    const ev = getHarmonyStepEvent(step, this.state.harmony.rhythm);
    if (!ev) return;

    const voiced = voiceChord(chordSymbol, this.state.harmony.voicings);
    if (ev.mode === 'arp') {
      const note = voiced[(ev.arpIndex ?? 0) % voiced.length];
      this.harmonySynth.triggerAttackRelease(note, ev.duration, time, ev.velocity);
    } else {
      this.harmonySynth.triggerAttackRelease(voiced, ev.duration, time, ev.velocity);
    }
  }

  private triggerLead(time: number, bar: number, step: number): void {
    if (!this.leadSynth || !this.state.lead.active || this.state.lead.melody.length === 0) return;

    // Determine loop length in steps (either 16 steps = 1 bar, 32 = 2 bars, or 64 = 4 bars)
    const maxBeat = Math.max(...this.state.lead.melody.map((n) => n.beat), 0);
    const loopSteps = maxBeat >= 8 ? 64 : maxBeat >= 4 ? 32 : 16;
    const positionInLoop = (bar * 16 + step) % loopSteps;

    for (const note of this.state.lead.melody) {
      const noteStep = Math.round(note.beat * 4) % loopSteps;
      if (noteStep === positionInLoop) {
        this.leadSynth.triggerAttackRelease(
          note.note,
          normalizeDuration(note.duration),
          time,
          note.velocity ?? 0.76,
        );
        break; // mono synth: one note per step
      }
    }
  }

  // --- Voice & Kit Sculpting ---

  private applyDrumKitVoice(kit: DrumKit): void {
    if (!this.kickSynth || !this.snareNoise || !this.percSynth || !this.drumReverb) return;

    switch (kit) {
      case 'acoustic_live':
        this.kickSynth.set({
          pitchDecay: 0.032,
          octaves: 3.6,
          envelope: { attack: 0.002, decay: 0.22, sustain: 0.01, release: 0.18 },
        });
        this.snareNoise.set({
          noise: { type: 'pink' },
          envelope: { attack: 0.002, decay: 0.19, sustain: 0 },
        });
        this.drumReverb.wet.rampTo(0.24, 0.08);
        break;
      case 'disco_vintage':
        this.kickSynth.set({
          pitchDecay: 0.038,
          octaves: 4.5,
          envelope: { attack: 0.001, decay: 0.24, sustain: 0.01, release: 0.2 },
        });
        this.snareNoise.set({
          noise: { type: 'white' },
          envelope: { attack: 0.001, decay: 0.18, sustain: 0 },
        });
        this.drumReverb.wet.rampTo(0.2, 0.08);
        break;
      case 'techno_punch':
      case '909':
        this.kickSynth.set({
          pitchDecay: 0.055,
          octaves: 6.5,
          envelope: { attack: 0.001, decay: 0.32, sustain: 0.02, release: 0.25 },
        });
        this.snareNoise.set({
          noise: { type: 'white' },
          envelope: { attack: 0.001, decay: 0.14, sustain: 0 },
        });
        this.drumReverb.wet.rampTo(0.12, 0.08);
        break;
      case '808':
        this.kickSynth.set({
          pitchDecay: 0.08,
          octaves: 5.0,
          envelope: { attack: 0.002, decay: 0.55, sustain: 0.04, release: 0.4 },
        });
        this.snareNoise.set({
          noise: { type: 'white' },
          envelope: { attack: 0.001, decay: 0.13, sustain: 0 },
        });
        this.drumReverb.wet.rampTo(0.1, 0.08);
        break;
      case 'afro_perc':
      default:
        this.kickSynth.set({
          pitchDecay: 0.045,
          octaves: 5.2,
          envelope: { attack: 0.002, decay: 0.28, sustain: 0.01, release: 0.22 },
        });
        this.snareNoise.set({
          noise: { type: 'pink' },
          envelope: { attack: 0.002, decay: 0.14, sustain: 0 },
        });
        this.drumReverb.wet.rampTo(0.18, 0.08);
        break;
    }
  }

  private applyBassVoice(preset: BassPreset, effects: string[]): void {
    if (!this.bassSynth || !this.bassFilter || !this.bassDistortion) return;

    switch (preset) {
      case 'acid_303':
        this.bassSynth.set({
          oscillator: { type: 'sawtooth' },
          envelope: { attack: 0.004, decay: 0.15, sustain: 0.2, release: 0.08 },
          filterEnvelope: { baseFrequency: 180, octaves: 3.8, decay: 0.14 },
        });
        this.state.bass.cutoffHz = 680;
        this.state.bass.resonance = 7.5;
        break;
      case 'disco_finger':
        this.bassSynth.set({
          oscillator: { type: 'triangle' },
          envelope: { attack: 0.005, decay: 0.22, sustain: 0.35, release: 0.12 },
          filterEnvelope: { baseFrequency: 160, octaves: 2.5, decay: 0.15 },
        });
        this.state.bass.cutoffHz = 950;
        this.state.bass.resonance = 2.0;
        break;
      case 'reese_warm':
        this.bassSynth.set({
          oscillator: { type: 'fatsawtooth' },
          envelope: { attack: 0.015, decay: 0.3, sustain: 0.65, release: 0.25 },
          filterEnvelope: { baseFrequency: 100, octaves: 2.0, decay: 0.28 },
        });
        this.state.bass.cutoffHz = 360;
        this.state.bass.resonance = 2.8;
        break;
      case 'analog_sub':
      default:
        this.bassSynth.set({
          oscillator: { type: 'sawtooth' },
          envelope: { attack: 0.006, decay: 0.18, sustain: 0.45, release: 0.12 },
          filterEnvelope: { baseFrequency: 110, octaves: 2.6, decay: 0.16 },
        });
        this.state.bass.cutoffHz = 420;
        this.state.bass.resonance = 3.2;
        break;
    }

    const hasDrive = effects.some((e) => e.includes('dist') || e.includes('sat') || e.includes('overdrive'));
    this.bassDistortion.wet.rampTo(hasDrive ? 0.38 : 0.18, 0.08);
    this.bassFilter.frequency.rampTo(this.state.bass.cutoffHz, 0.08);
    this.bassFilter.Q.rampTo(this.state.bass.resonance, 0.08);
  }

  private applyHarmonyVoice(preset: HarmonyPreset, effects: string[]): void {
    if (
      !this.harmonySynth ||
      !this.harmonyFilter ||
      !this.harmonyPhaser ||
      !this.harmonyRotary ||
      !this.harmonyChorus ||
      !this.harmonyDelay ||
      !this.harmonyReverb
    ) {
      return;
    }

    this.harmonySynth.releaseAll();

    const fxSet = new Set(effects.map((e) => e.toLowerCase()));
    const wantPhaser = fxSet.has('phaser') || effects.some((e) => e.includes('phaser'));
    const wantLeslie =
      fxSet.has('leslie') ||
      fxSet.has('rotary') ||
      effects.some((e) => e.includes('leslie') || e.includes('rotary'));
    const wantDelay = fxSet.has('delay') || effects.some((e) => e.includes('delay'));
    const wantChorus = fxSet.has('chorus') || effects.some((e) => e.includes('chorus'));

    switch (preset) {
      case 'organ_leslie':
        this.harmonySynth.set({
          harmonicity: 2,
          modulationIndex: 3.4,
          oscillator: { type: 'triangle' },
          envelope: { attack: 0.008, decay: 0.12, sustain: 0.85, release: 0.18 },
          modulation: { type: 'sine' },
          modulationEnvelope: { attack: 0.01, decay: 0.1, sustain: 0.75, release: 0.15 },
          volume: -10,
        });
        this.harmonyFilter.frequency.rampTo(2900, 0.08);
        this.harmonyRotary.frequency.rampTo(6.2, 0.1);
        this.harmonyRotary.wet.rampTo(0.72, 0.08);
        this.harmonyPhaser.wet.rampTo(wantPhaser ? 0.78 : 0.45, 0.08);
        this.harmonyChorus.wet.rampTo(0.35, 0.08);
        this.harmonyDelay.wet.rampTo(wantDelay ? 0.25 : 0.06, 0.08);
        this.harmonyReverb.wet.rampTo(0.28, 0.08);
        break;
      case 'warm_pad':
        this.harmonySynth.set({
          harmonicity: 1,
          modulationIndex: 0.9,
          oscillator: { type: 'sawtooth' },
          envelope: { attack: 0.35, decay: 0.6, sustain: 0.8, release: 1.4 },
          modulation: { type: 'sine' },
          modulationEnvelope: { attack: 0.3, decay: 0.5, sustain: 0.4, release: 1.0 },
          volume: -12,
        });
        this.harmonyFilter.frequency.rampTo(1550, 0.12);
        this.harmonyRotary.wet.rampTo(wantLeslie ? 0.55 : 0, 0.08);
        this.harmonyPhaser.wet.rampTo(wantPhaser ? 0.6 : 0.1, 0.08);
        this.harmonyChorus.wet.rampTo(0.55, 0.08);
        this.harmonyDelay.wet.rampTo(wantDelay ? 0.3 : 0.12, 0.08);
        this.harmonyReverb.wet.rampTo(0.48, 0.08);
        break;
      case 'pluck':
        this.harmonySynth.set({
          harmonicity: 3,
          modulationIndex: 4.2,
          oscillator: { type: 'triangle' },
          envelope: { attack: 0.004, decay: 0.18, sustain: 0.05, release: 0.22 },
          modulation: { type: 'sine' },
          modulationEnvelope: { attack: 0.002, decay: 0.1, sustain: 0.02, release: 0.12 },
          volume: -8,
        });
        this.harmonyFilter.frequency.rampTo(4200, 0.08);
        this.harmonyRotary.wet.rampTo(wantLeslie ? 0.45 : 0, 0.08);
        this.harmonyPhaser.wet.rampTo(wantPhaser ? 0.55 : 0, 0.08);
        this.harmonyChorus.wet.rampTo(wantChorus ? 0.3 : 0.12, 0.08);
        this.harmonyDelay.wet.rampTo(0.32, 0.08);
        this.harmonyReverb.wet.rampTo(0.24, 0.08);
        break;
      case 'rhodes':
      default:
        this.harmonySynth.set({
          harmonicity: 2,
          modulationIndex: 1.6,
          oscillator: { type: 'sine' },
          envelope: { attack: 0.015, decay: 0.42, sustain: 0.48, release: 0.85 },
          modulation: { type: 'triangle' },
          modulationEnvelope: { attack: 0.008, decay: 0.22, sustain: 0.15, release: 0.35 },
          volume: -9,
        });
        this.harmonyFilter.frequency.rampTo(3400, 0.08);
        this.harmonyRotary.frequency.rampTo(3.4, 0.1);
        this.harmonyRotary.wet.rampTo(wantLeslie ? 0.65 : 0.22, 0.08);
        this.harmonyPhaser.wet.rampTo(wantPhaser ? 0.65 : 0, 0.08);
        this.harmonyChorus.wet.rampTo(0.28, 0.08);
        this.harmonyDelay.wet.rampTo(wantDelay ? 0.25 : 0.08, 0.08);
        this.harmonyReverb.wet.rampTo(0.28, 0.08);
        break;
    }
  }

  private applyLeadVoice(preset: LeadPreset, effects: string[]): void {
    if (!this.leadSynth || !this.leadDelay || !this.leadReverb) return;

    const wantLeslie = effects.some((e) => e.includes('leslie') || e.includes('rotary'));
    const wantPhaser = effects.some((e) => e.includes('phaser'));

    switch (preset) {
      case 'organ_lead':
        this.leadSynth.set({
          oscillator: { type: 'fatsawtooth', count: 3, spread: 14 },
          envelope: { attack: 0.006, decay: 0.08, sustain: 0.88, release: 0.14 },
          filter: { Q: 1.4, type: 'lowpass', rolloff: -12 },
          filterEnvelope: { baseFrequency: 1750, octaves: 1.3, decay: 0.15 },
        });
        this.leadRotary?.wet.rampTo(0.68, 0.08);
        this.leadPhaser?.wet.rampTo(wantPhaser ? 0.65 : 0.32, 0.08);
        break;
      case 'acid_lead':
        this.leadSynth.set({
          oscillator: { type: 'sawtooth' },
          envelope: { attack: 0.006, decay: 0.16, sustain: 0.35, release: 0.2 },
          filter: { Q: 6, type: 'lowpass', rolloff: -24 },
          filterEnvelope: { baseFrequency: 450, octaves: 3.4, decay: 0.18 },
        });
        this.leadRotary?.wet.rampTo(wantLeslie ? 0.55 : 0, 0.08);
        this.leadPhaser?.wet.rampTo(wantPhaser ? 0.55 : 0, 0.08);
        break;
      case 'flute_synth':
        this.leadSynth.set({
          oscillator: { type: 'sine' },
          envelope: { attack: 0.06, decay: 0.2, sustain: 0.72, release: 0.4 },
          filter: { Q: 1.2, type: 'lowpass', rolloff: -12 },
          filterEnvelope: { baseFrequency: 1100, octaves: 1.5, decay: 0.3 },
        });
        this.leadRotary?.wet.rampTo(wantLeslie ? 0.5 : 0, 0.08);
        this.leadPhaser?.wet.rampTo(wantPhaser ? 0.45 : 0, 0.08);
        break;
      case 'analog_lead':
        this.leadSynth.set({
          oscillator: { type: 'square' },
          envelope: { attack: 0.012, decay: 0.24, sustain: 0.55, release: 0.35 },
          filter: { Q: 2.5, type: 'lowpass', rolloff: -24 },
          filterEnvelope: { baseFrequency: 520, octaves: 2.8, decay: 0.22 },
        });
        this.leadRotary?.wet.rampTo(wantLeslie ? 0.55 : 0, 0.08);
        this.leadPhaser?.wet.rampTo(wantPhaser ? 0.55 : 0, 0.08);
        break;
      case 'bell_synth':
      default:
        this.leadSynth.set({
          oscillator: { type: 'triangle' },
          envelope: { attack: 0.008, decay: 0.28, sustain: 0.3, release: 0.55 },
          filter: { Q: 1.8, type: 'lowpass', rolloff: -12 },
          filterEnvelope: { baseFrequency: 780, octaves: 2.4, decay: 0.24 },
        });
        this.leadRotary?.wet.rampTo(wantLeslie ? 0.55 : 0, 0.08);
        this.leadPhaser?.wet.rampTo(wantPhaser ? 0.5 : 0, 0.08);
        break;
    }

    const hasDry = effects.some((e) => e.includes('dry'));
    this.leadDelay.wet.rampTo(hasDry ? 0.05 : preset === 'organ_lead' ? 0.2 : 0.28, 0.08);
    this.leadReverb.wet.rampTo(hasDry ? 0.1 : 0.3, 0.08);
  }

  // --- Dynamic Custom Track Synthesis & Triggering ---

  private disposeCustomTrackNode(id: string): void {
    const node = this.customNodes.get(id);
    if (!node) return;
    try {
      node.poly?.releaseAll();
      node.poly?.dispose();
      node.mono?.dispose();
      node.perc?.dispose();
      node.shaker?.dispose();
      node.fx.forEach((f) => f.dispose());
      node.meter.dispose();
      node.channel.dispose();
    } catch {
      // Ignore already-disposed Tone nodes
    }
    this.customNodes.delete(id);
  }

  private mountCustomTrackNode(track: CustomTrack): void {
    if (!this.masterGain) return;
    this.disposeCustomTrackNode(track.id);

    const channel = new Tone.Channel({ volume: track.volumeDb });
    const meter = new Tone.Meter({ smoothing: 0.78 });
    channel.connect(this.masterGain);
    channel.connect(meter);

    const fx: Tone.ToneAudioNode[] = [];
    const node: CustomTrackNode = {
      instrument: track.instrument,
      channel,
      meter,
      fx,
    };

    const fxTags = new Set(track.effects.map((e) => e.toLowerCase()));

    switch (track.instrument) {
      case 'arpeggiator': {
        const delay = new Tone.PingPongDelay({ delayTime: '8n.', feedback: 0.34, wet: 0.32 });
        const reverb = new Tone.Reverb({ decay: 1.8, wet: 0.24 });
        const mono = new Tone.MonoSynth({
          oscillator: { type: 'sawtooth' },
          envelope: { attack: 0.005, decay: 0.14, sustain: 0.12, release: 0.18 },
          filter: { type: 'lowpass', Q: 3.2, rolloff: -24 },
          filterEnvelope: {
            attack: 0.004,
            decay: 0.14,
            sustain: 0.15,
            release: 0.15,
            baseFrequency: 420,
            octaves: 3.2,
          },
          volume: -6,
        });
        mono.chain(delay, reverb, channel);
        fx.push(delay, reverb);
        node.mono = mono;
        break;
      }
      case 'strings_pad': {
        const filter = new Tone.Filter({ type: 'lowpass', frequency: 2400, Q: 0.7 });
        const chorus = new Tone.Chorus({ frequency: 1.2, delayTime: 4, depth: 0.6, wet: 0.55 }).start();
        const reverb = new Tone.Reverb({ decay: 3.2, wet: 0.48 });
        const poly = new Tone.PolySynth(Tone.Synth, {
          oscillator: { type: 'fatsawtooth', count: 3, spread: 24 },
          envelope: { attack: 0.45, decay: 0.6, sustain: 0.82, release: 1.4 },
          volume: -12,
        });
        poly.maxPolyphony = 8;
        poly.chain(filter, chorus, reverb, channel);
        fx.push(filter, chorus, reverb);
        node.poly = poly;
        break;
      }
      case 'funk_guitar': {
        const filter = new Tone.Filter({ type: 'bandpass', frequency: 1650, Q: 1.1 });
        const phaser = new Tone.Phaser({
          frequency: 0.9,
          octaves: 2.5,
          stages: 8,
          Q: 6,
          baseFrequency: 420,
          wet: fxTags.has('phaser') ? 0.55 : 0.28,
        });
        const chorus = new Tone.Chorus({ frequency: 2.4, delayTime: 2.5, depth: 0.4, wet: 0.32 }).start();
        const poly = new Tone.PolySynth(Tone.Synth, {
          oscillator: { type: 'sawtooth' },
          envelope: { attack: 0.003, decay: 0.09, sustain: 0.02, release: 0.07 },
          volume: -7,
        });
        poly.maxPolyphony = 8;
        poly.chain(filter, phaser, chorus, channel);
        fx.push(filter, phaser, chorus);
        node.poly = poly;
        break;
      }
      case 'brass_stabs': {
        const filter = new Tone.Filter({ type: 'lowpass', frequency: 2600, Q: 2.2 });
        const reverb = new Tone.Reverb({ decay: 1.4, wet: 0.24 });
        const poly = new Tone.PolySynth(Tone.Synth, {
          oscillator: { type: 'sawtooth' },
          envelope: { attack: 0.025, decay: 0.22, sustain: 0.45, release: 0.22 },
          volume: -10,
        });
        poly.maxPolyphony = 8;
        poly.chain(filter, reverb, channel);
        fx.push(filter, reverb);
        node.poly = poly;
        break;
      }
      case 'percussion': {
        const reverb = new Tone.Reverb({ decay: 0.9, wet: 0.22 });
        const shakerFilter = new Tone.Filter({ type: 'bandpass', frequency: 5800, Q: 2.2 });
        const perc = new Tone.MembraneSynth({
          pitchDecay: 0.022,
          octaves: 3.0,
          oscillator: { type: 'triangle' },
          envelope: { attack: 0.002, decay: 0.13, sustain: 0, release: 0.09 },
          volume: -5,
        });
        const shaker = new Tone.NoiseSynth({
          noise: { type: 'pink' },
          envelope: { attack: 0.004, decay: 0.04, sustain: 0 },
          volume: -12,
        });
        perc.chain(reverb, channel);
        shaker.chain(shakerFilter, channel);
        fx.push(reverb, shakerFilter);
        node.perc = perc;
        node.shaker = shaker;
        break;
      }
      case 'vocal_choir': {
        // Warm Ooh/Aah parallel formant filter bank (F1/F2/F3) + Chorus + lush Reverb
        const f1 = new Tone.Filter({ type: 'bandpass', frequency: 520, Q: 4.2 });
        const f2 = new Tone.Filter({ type: 'bandpass', frequency: 1120, Q: 5.0 });
        const f3 = new Tone.Filter({ type: 'bandpass', frequency: 2450, Q: 5.8 });
        const formantSum = new Tone.Gain(1.7);
        const chorus = new Tone.Chorus({ frequency: 1.4, delayTime: 3.8, depth: 0.55, wet: 0.5 }).start();
        const reverb = new Tone.Reverb({ decay: 3.4, wet: 0.48 });
        const poly = new Tone.PolySynth(Tone.Synth, {
          oscillator: { type: 'fatsawtooth', count: 3, spread: 18 },
          envelope:
            track.pattern === 'vocal_chops'
              ? { attack: 0.015, decay: 0.16, sustain: 0.35, release: 0.24 }
              : { attack: 0.28, decay: 0.5, sustain: 0.8, release: 1.25 },
          volume: -10,
        });
        poly.maxPolyphony = 8;
        poly.connect(f1);
        poly.connect(f2);
        poly.connect(f3);
        f1.connect(formantSum);
        f2.connect(formantSum);
        f3.connect(formantSum);
        formantSum.chain(chorus, reverb, channel);
        fx.push(f1, f2, f3, formantSum, chorus, reverb);
        node.poly = poly;
        break;
      }
      case 'counter_melody':
      default: {
        const delay = new Tone.PingPongDelay({ delayTime: '8n', feedback: 0.28, wet: 0.26 });
        const reverb = new Tone.Reverb({ decay: 2.0, wet: 0.28 });
        const mono = new Tone.MonoSynth({
          oscillator: { type: 'triangle' },
          envelope: { attack: 0.015, decay: 0.2, sustain: 0.45, release: 0.35 },
          filter: { type: 'lowpass', Q: 1.8, rolloff: -12 },
          filterEnvelope: {
            attack: 0.015,
            decay: 0.22,
            sustain: 0.35,
            release: 0.3,
            baseFrequency: 650,
            octaves: 2.2,
          },
          volume: -7,
        });
        mono.chain(delay, reverb, channel);
        fx.push(delay, reverb);
        node.mono = mono;
        break;
      }
    }

    this.customNodes.set(track.id, node);
  }

  private triggerCustomTracks(
    time: number,
    bar: number,
    step: number,
    chordSymbol: string,
  ): void {
    if (this.state.customTracks.length === 0) return;
    const voiced = voiceChord(chordSymbol, 'house_7th');
    const upperVoiced = voiced.map((n) => {
      const m = n.match(/^([A-G][#b]?)(\d)$/);
      return m ? `${m[1]}${Math.min(6, Number(m[2]) + 1)}` : n;
    });

    for (const track of this.state.customTracks) {
      const node = this.customNodes.get(track.id);
      if (!node) continue;

      switch (track.instrument) {
        case 'arpeggiator': {
          if (!node.mono) break;
          const pool = [...voiced, ...upperVoiced.slice(0, 2)];
          if (step % 2 === 0 || track.pattern === 'arp_bounce') {
            const idxRaw = track.pattern === 'arp_bounce' ? step : step / 2;
            const idx =
              track.pattern === 'arp_down'
                ? pool.length - 1 - (idxRaw % pool.length)
                : idxRaw % pool.length;
            const vel = step % 4 === 0 ? 0.82 : 0.62;
            node.mono.triggerAttackRelease(pool[idx], '16n', time, vel);
          }
          break;
        }
        case 'strings_pad': {
          if (!node.poly) break;
          if (step === 0) {
            node.poly.triggerAttackRelease(upperVoiced.slice(0, 4), '1m', time, 0.56);
          }
          break;
        }
        case 'funk_guitar': {
          if (!node.poly) break;
          // Crisp syncopated 16th-note disco/funk guitar chops
          const chopVel: Record<number, number> = {
            2: 0.72,
            3: 0.45,
            6: 0.82,
            8: 0.55,
            10: 0.76,
            11: 0.48,
            14: 0.85,
            15: 0.52,
          };
          const vel = chopVel[step];
          if (vel) {
            node.poly.triggerAttackRelease(upperVoiced.slice(0, 3), '32n', time, vel);
          }
          break;
        }
        case 'brass_stabs': {
          if (!node.poly) break;
          const stabSteps: Record<number, { dur: string; vel: number }> = {
            0: { dur: '8n', vel: 0.84 },
            6: { dur: '16n', vel: 0.76 },
            14: { dur: '8n', vel: 0.82 },
          };
          const ev = stabSteps[step];
          if (ev) {
            node.poly.triggerAttackRelease(voiced.slice(0, 4), ev.dur, time, ev.vel);
          }
          break;
        }
        case 'percussion': {
          const congaSteps: Record<number, { note: string; vel: number }> = {
            2: { note: 'C4', vel: 0.78 },
            5: { note: 'G3', vel: 0.65 },
            7: { note: 'D4', vel: 0.82 },
            10: { note: 'C4', vel: 0.72 },
            13: { note: 'A3', vel: 0.76 },
            15: { note: 'E4', vel: 0.64 },
          };
          const c = congaSteps[step];
          if (c && node.perc) {
            node.perc.triggerAttackRelease(c.note, '16n', time, c.vel);
          }
          if (step % 2 === 1 && node.shaker) {
            node.shaker.triggerAttackRelease('32n', time, 0.55);
          }
          break;
        }
        case 'vocal_choir': {
          if (!node.poly) break;
          if (track.pattern === 'vocal_chops') {
            // Syncopated house vocal chops harmonized to the chord
            const chopSteps: Record<number, { dur: string; vel: number; high?: boolean }> = {
              0: { dur: '8n', vel: 0.78 },
              3: { dur: '16n', vel: 0.68, high: true },
              6: { dur: '8n', vel: 0.82 },
              10: { dur: '8n', vel: 0.74, high: true },
              14: { dur: '16n', vel: 0.8 },
            };
            const ev = chopSteps[step];
            if (ev) {
              node.poly.set({ envelope: { attack: 0.015, decay: 0.16, sustain: 0.35, release: 0.24 } });
              const notes = ev.high ? upperVoiced.slice(0, 3) : voiced.slice(0, 3);
              node.poly.triggerAttackRelease(notes, ev.dur, time, ev.vel);
            }
          } else if (step === 0) {
            node.poly.set({ envelope: { attack: 0.28, decay: 0.5, sustain: 0.8, release: 1.25 } });
            node.poly.triggerAttackRelease(voiced.slice(0, 4), '1m', time, 0.64);
          }
          break;
        }
        case 'counter_melody': {
          if (!node.mono) break;
          if (track.notes && track.notes.length > 0) {
            const maxBeat = Math.max(...track.notes.map((n) => n.beat), 0);
            const loopSteps = maxBeat >= 8 ? 64 : maxBeat >= 4 ? 32 : 16;
            const pos = (bar * 16 + step) % loopSteps;
            const hit = track.notes.find((n) => Math.round(n.beat * 4) % loopSteps === pos);
            if (hit) {
              node.mono.triggerAttackRelease(
                hit.note,
                normalizeDuration(hit.duration),
                time,
                hit.velocity ?? 0.74,
              );
            }
          } else {
            // Musical call-and-response chord-tone counter melody
            const counterSteps: Record<number, { idx: number; dur: string; vel: number }> = {
              4: { idx: 2, dur: '8n', vel: 0.72 },
              6: { idx: 1, dur: '16n', vel: 0.66 },
              10: { idx: 3, dur: '8n.', vel: 0.78 },
              14: { idx: 0, dur: '8n', vel: 0.7 },
            };
            const ev = counterSteps[step];
            if (ev) {
              const note = upperVoiced[ev.idx % upperVoiced.length];
              node.mono.triggerAttackRelease(note, ev.dur, time, ev.vel);
            }
          }
          break;
        }
      }
    }
  }

  private disposeVocalTrackNode(id: string): void {
    const node = this.vocalNodes.get(id);
    if (!node) return;
    try {
      node.player.stop();
      node.player.dispose();
      node.hpFilter.dispose();
      node.compressor.dispose();
      node.pitchShift.dispose();
      node.delay.dispose();
      node.reverb.dispose();
      node.meter.dispose();
      node.channel.dispose();
    } catch {
      // Ignore already-disposed Tone nodes
    }
    this.vocalNodes.delete(id);
  }

  private triggerVocalTracks(time: number, bar: number, step: number): void {
    if (step !== 0 || this.state.vocalTracks.length === 0) return;

    for (const track of this.state.vocalTracks) {
      if (bar % track.bars !== 0) continue;
      const node = this.vocalNodes.get(track.id);
      if (!node || !node.player.loaded) continue;

      const loopDurSec = track.bars * 4 * (60 / this.state.bpm) - 0.03;
      const playDur = Math.min(node.player.buffer.duration, Math.max(0.25, loopDurSec));
      try {
        node.player.stop(time);
      } catch {
        // Ignore if player wasn't running
      }
      node.player.start(time, 0, playDur);
    }
  }

  private applyMixerState(): void {
    const coreSolo = (Object.values(this.state.tracks) as Array<{ solo: boolean }>).some(
      (t) => t.solo,
    );
    const customSolo = this.state.customTracks.some((t) => t.solo);
    const vocalSolo = this.state.vocalTracks.some((v) => v.solo);
    const anySolo = coreSolo || customSolo || vocalSolo;

    if (this.channels) {
      (Object.keys(this.channels) as TrackId[]).forEach((track) => {
        const cfg = this.state.tracks[track];
        const ch = this.channels![track];
        ch.volume.rampTo(cfg.volumeDb, 0.04);
        ch.mute = cfg.muted || (anySolo && !cfg.solo);
      });
    }

    for (const track of this.state.customTracks) {
      const node = this.customNodes.get(track.id);
      if (!node) continue;
      node.channel.volume.rampTo(track.volumeDb, 0.04);
      node.channel.mute = track.muted || (anySolo && !track.solo);
    }

    for (const vocal of this.state.vocalTracks) {
      const node = this.vocalNodes.get(vocal.id);
      if (!node) continue;
      node.channel.volume.rampTo(vocal.volumeDb, 0.04);
      node.channel.mute = vocal.muted || (anySolo && !vocal.solo);
    }
  }

  // --- Safe Resolver Helpers ---

  private resolveStyle(raw: string): GrooveStyle {
    const clean = String(raw || '').toLowerCase().replace(/[\s-]+/g, '_');
    if ((VALID_STYLES as string[]).includes(clean)) return clean as GrooveStyle;
    if (clean.includes('disco') || clean.includes('funk')) return 'disco';
    if (clean.includes('techno') || clean.includes('melodic')) return 'melodic_techno';
    if (clean.includes('live') || clean.includes('acoustic') || clean.includes('jazz')) {
      return 'live_drums';
    }
    return 'afro_house';
  }

  private resolveDrumKit(raw: string): DrumKit {
    const clean = String(raw || '').toLowerCase().replace(/[\s-]+/g, '_');
    if ((VALID_KITS as string[]).includes(clean)) return clean as DrumKit;
    if (clean.includes('live') || clean.includes('acoustic')) return 'acoustic_live';
    if (clean.includes('disco') || clean.includes('vintage')) return 'disco_vintage';
    if (clean.includes('techno') || clean.includes('punch')) return 'techno_punch';
    if (clean.includes('808')) return '808';
    if (clean.includes('909')) return '909';
    return 'afro_perc';
  }

  private resolveHarmonyPreset(raw: string): HarmonyPreset {
    const clean = String(raw || '').toLowerCase().replace(/[\s-]+/g, '_');
    if ((VALID_HARMONY_PRESETS as string[]).includes(clean)) return clean as HarmonyPreset;
    if (clean.includes('organ') || clean.includes('leslie') || clean.includes('hammond')) {
      return 'organ_leslie';
    }
    if (clean.includes('pad') || clean.includes('warm') || clean.includes('string')) {
      return 'warm_pad';
    }
    if (clean.includes('pluck') || clean.includes('stab') || clean.includes('harp')) {
      return 'pluck';
    }
    return 'rhodes';
  }

  private resolveBassPreset(raw: string): BassPreset {
    const clean = String(raw || '').toLowerCase().replace(/[\s-]+/g, '_');
    if ((VALID_BASS_PRESETS as string[]).includes(clean)) return clean as BassPreset;
    if (clean.includes('acid') || clean.includes('303')) return 'acid_303';
    if (clean.includes('disco') || clean.includes('finger') || clean.includes('slap')) {
      return 'disco_finger';
    }
    if (clean.includes('reese') || clean.includes('warm')) return 'reese_warm';
    return 'analog_sub';
  }

  private resolveLeadPreset(raw: string): LeadPreset {
    const clean = String(raw || '').toLowerCase().replace(/[\s-]+/g, '_');
    if ((VALID_LEAD_PRESETS as string[]).includes(clean)) return clean as LeadPreset;
    if (clean.includes('organ') || clean.includes('leslie') || clean.includes('hammond') || clean.includes('b3')) {
      return 'organ_lead';
    }
    if (clean.includes('acid') || clean.includes('saw')) return 'acid_lead';
    if (clean.includes('flute') || clean.includes('breath') || clean.includes('soft')) {
      return 'flute_synth';
    }
    if (clean.includes('analog') || clean.includes('square') || clean.includes('synth')) {
      return 'analog_lead';
    }
    return 'bell_synth';
  }

  private resolveBassVibe(raw: string): BassVibe {
    const clean = String(raw || '').toLowerCase().replace(/[\s-]+/g, '_');
    if ((VALID_BASS_VIBES as string[]).includes(clean)) return clean as BassVibe;
    if (clean.includes('disco') || clean.includes('octave') || clean.includes('funk')) {
      return 'disco_octave';
    }
    if (clean.includes('roll') || clean.includes('techno') || clean.includes('drive')) {
      return 'rolling_techno';
    }
    if (clean.includes('live') || clean.includes('groove') || clean.includes('pocket')) {
      return 'live_groove';
    }
    if (clean.includes('sub') || clean.includes('pulse') || clean.includes('deep')) {
      return 'sub_pulse';
    }
    if (clean.includes('sync')) return 'syncopated';
    return 'afro_bounce';
  }

  private resolveHarmonyVoicing(raw: string): HarmonyVoicing {
    const clean = String(raw || '').toLowerCase().replace(/[\s-]+/g, '_');
    if ((VALID_HARMONY_VOICINGS as string[]).includes(clean)) return clean as HarmonyVoicing;
    if (clean.includes('jazz') || clean.includes('ext') || clean.includes('neo')) {
      return 'jazz_extended';
    }
    if (clean.includes('open') || clean.includes('wide') || clean.includes('triad')) {
      return 'open_triad';
    }
    if (clean.includes('tight') || clean.includes('stab') || clean.includes('funk')) {
      return 'tight_stab';
    }
    return 'house_7th';
  }

  private resolveHarmonyRhythm(raw: string): HarmonyRhythm {
    const clean = String(raw || '').toLowerCase().replace(/[\s-]+/g, '_');
    if ((VALID_HARMONY_RHYTHMS as string[]).includes(clean)) return clean as HarmonyRhythm;
    if (clean.includes('disco') || clean.includes('chop') || clean.includes('funk')) {
      return 'disco_chop';
    }
    if (clean.includes('pad') || clean.includes('sustain') || clean.includes('hold')) {
      return 'pad_sustain';
    }
    if (clean.includes('organ') || clean.includes('comp')) return 'organ_comp';
    if (clean.includes('off') || clean.includes('stab')) return 'offbeat_stab';
    if (clean.includes('arp')) return 'arpeggio';
    return 'afro_chords';
  }

  private resolveCustomInstrument(raw: string): CustomInstrument {
    const clean = String(raw || '').toLowerCase().replace(/[\s-]+/g, '_');
    if ((VALID_CUSTOM_INSTRUMENTS as string[]).includes(clean)) return clean as CustomInstrument;
    if (clean.includes('vocal') || clean.includes('choir') || clean.includes('voice') || clean.includes('vox')) {
      return 'vocal_choir';
    }
    if (clean.includes('arp')) return 'arpeggiator';
    if (clean.includes('string') || clean.includes('pad') || clean.includes('violin') || clean.includes('synth_pad')) {
      return 'strings_pad';
    }
    if (clean.includes('guitar') || clean.includes('funk') || clean.includes('strum') || clean.includes('nile')) {
      return 'funk_guitar';
    }
    if (clean.includes('brass') || clean.includes('horn') || clean.includes('stab') || clean.includes('trumpet')) {
      return 'brass_stabs';
    }
    if (clean.includes('perc') || clean.includes('conga') || clean.includes('bongo') || clean.includes('shaker')) {
      return 'percussion';
    }
    if (clean.includes('counter') || clean.includes('melody') || clean.includes('lead') || clean.includes('flute')) {
      return 'counter_melody';
    }
    return 'arpeggiator';
  }

  private resolveCustomPattern(raw: string, fallback: CustomTrackPattern): CustomTrackPattern {
    const clean = String(raw || '').toLowerCase().replace(/[\s-]+/g, '_');
    if ((VALID_CUSTOM_PATTERNS as string[]).includes(clean)) return clean as CustomTrackPattern;
    if (clean.includes('vocal_chop') || (clean.includes('vocal') && clean.includes('chop'))) {
      return 'vocal_chops';
    }
    if (clean.includes('choir')) return 'choir_swell';
    if (clean.includes('down')) return 'arp_down';
    if (clean.includes('bounce') || clean.includes('16')) return 'arp_bounce';
    if (clean.includes('arp')) return 'arp_up';
    if (clean.includes('swell') || clean.includes('sustain')) return 'sustain_swell';
    if (clean.includes('funk') || clean.includes('chop')) return 'funk_16th';
    if (clean.includes('stab') || clean.includes('off')) return 'offbeat_stabs';
    if (clean.includes('perc') || clean.includes('poly')) return 'poly_perc';
    if (clean.includes('counter') || clean.includes('melody')) return 'melodic_counter';
    return fallback;
  }

  private emitState(): void {
    this.callbacks.onStateChange?.(this.getState());
  }

  private emitTelemetry(): void {
    this.callbacks.onTelemetry?.(this.getTelemetry());
  }
}

export const studioAudioEngine = new StudioAudioEngine();
