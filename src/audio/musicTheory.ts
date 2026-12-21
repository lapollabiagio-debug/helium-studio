import type {
  BassVibe,
  DrumKit,
  GrooveStyle,
  HarmonyRhythm,
  HarmonyVoicing,
} from '../types/studio';

const NOTE_TO_SEMITONE: Record<string, number> = {
  C: 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  Fb: 4,
  'E#': 5,
  F: 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
  Cb: 11,
};

const SEMITONE_TO_NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiToNoteName(midi: number): string {
  const clamped = Math.max(24, Math.min(108, Math.round(midi)));
  const octave = Math.floor(clamped / 12) - 1;
  const note = SEMITONE_TO_NOTE[clamped % 12];
  return `${note}${octave}`;
}

export interface ParsedChord {
  symbol: string;
  rootMidi: number;
  bassMidi: number;
  intervals: number[];
  isMinor: boolean;
}

/**
 * Parses common jazz, house, disco, and pop chord symbols (e.g., Am9, Dm7, G7, Cmaj7, F#m7b5, Bb13, G/B)
 * into root/bass MIDI numbers and chord intervals.
 */
export function parseChordSymbol(rawSymbol: string): ParsedChord {
  const symbol = rawSymbol.trim();
  const match = symbol.match(/^([A-Ga-g])([#b]?)(.*)$/);
  if (!match) {
    return {
      symbol: symbol || 'Am7',
      rootMidi: 57, // A3
      bassMidi: 45, // A2
      intervals: [0, 3, 7, 10],
      isMinor: true,
    };
  }

  const rootLetter = match[1].toUpperCase();
  const accidental = match[2] || '';
  const rest = match[3] || '';
  const [qualityPart, slashBass] = rest.split('/');

  const rootSemitone = NOTE_TO_SEMITONE[`${rootLetter}${accidental}`] ?? 9;
  const rootMidi = 48 + rootSemitone; // C3..B3 range

  let bassSemitone = rootSemitone;
  if (slashBass) {
    const bassMatch = slashBass.trim().match(/^([A-Ga-g])([#b]?)/);
    if (bassMatch) {
      const key = `${bassMatch[1].toUpperCase()}${bassMatch[2] || ''}`;
      if (NOTE_TO_SEMITONE[key] !== undefined) {
        bassSemitone = NOTE_TO_SEMITONE[key];
      }
    }
  }
  const bassMidi = 36 + bassSemitone; // C2..B2 range

  const q = qualityPart.toLowerCase();
  const isHalfDim = q.includes('m7b5') || q.includes('ø');
  const isDim = !isHalfDim && (q.includes('dim') || q.includes('°'));
  const isAug = q.includes('aug') || q.includes('+');
  const isSus2 = q.includes('sus2');
  const isSus4 = q.includes('sus4') || (q.includes('sus') && !isSus2);
  const isMajorSeven = q.includes('maj7') || q.includes('maj9') || q.includes('maj13') || q.includes('Δ');
  const isMinor =
    !isMajorSeven &&
    !isDim &&
    !isHalfDim &&
    !isSus2 &&
    !isSus4 &&
    (q.startsWith('m') || q.startsWith('-'));

  let intervals: number[];
  if (isHalfDim) {
    intervals = [0, 3, 6, 10];
  } else if (isDim) {
    intervals = [0, 3, 6, 9];
  } else if (isAug) {
    intervals = [0, 4, 8];
  } else if (isSus2) {
    intervals = [0, 2, 7];
  } else if (isSus4) {
    intervals = [0, 5, 7];
  } else if (isMinor) {
    intervals = [0, 3, 7];
  } else {
    intervals = [0, 4, 7];
  }

  // Extensions
  if (isMajorSeven) {
    if (!intervals.includes(11)) intervals.push(11);
  } else if (q.includes('7') || q.includes('9') || q.includes('11') || q.includes('13')) {
    if (!isDim && !isHalfDim && !intervals.includes(10)) intervals.push(10);
  } else if (q.includes('6')) {
    intervals.push(9);
  }

  if (q.includes('9') || q.includes('add9')) {
    intervals.push(14);
  }
  if (q.includes('11')) {
    intervals.push(17);
  }
  if (q.includes('13')) {
    intervals.push(21);
  }

  return {
    symbol,
    rootMidi,
    bassMidi,
    intervals,
    isMinor: isMinor || isHalfDim || isDim,
  };
}

/**
 * Generates voice-led chord note names in a musical register (C3-C5) for the requested voicing style.
 */
export function voiceChord(symbol: string, voicing: HarmonyVoicing): string[] {
  const parsed = parseChordSymbol(symbol);
  let notes = parsed.intervals.map((iv) => parsed.rootMidi + iv);

  switch (voicing) {
    case 'jazz_extended': {
      // Drop root slightly or invert 7th/9th for smooth voice leading
      if (notes.length === 3) {
        notes.push(parsed.rootMidi + (parsed.isMinor ? 10 : 11));
      }
      notes = notes.map((m) => (m > 69 ? m - 12 : m));
      break;
    }
    case 'open_triad': {
      // Spread voicing: root, 5th, 10th (3rd up an octave), optional 7th
      const open: number[] = [parsed.rootMidi, parsed.rootMidi + 7];
      const third = parsed.intervals[1] ?? 4;
      open.push(parsed.rootMidi + third + 12);
      if (parsed.intervals[3] !== undefined) {
        open.push(parsed.rootMidi + parsed.intervals[3]);
      }
      notes = open;
      break;
    }
    case 'tight_stab': {
      // Compact midrange chord for disco / funk stabs
      notes = notes.slice(0, 4).map((m) => {
        let shifted = m;
        while (shifted < 55) shifted += 12;
        while (shifted > 72) shifted -= 12;
        return shifted;
      });
      break;
    }
    case 'house_7th':
    default: {
      // Lush deep/afro house cluster with root + 3rd + 5th + 7th/9th centered around C4
      if (notes.length === 3) {
        notes.push(parsed.rootMidi + (parsed.isMinor ? 10 : 11));
      }
      notes = notes.map((m) => (m < 53 ? m + 12 : m > 74 ? m - 12 : m));
      break;
    }
  }

  const uniqueSorted = Array.from(new Set(notes)).sort((a, b) => a - b);
  return uniqueSorted.map(midiToNoteName);
}

export interface DrumStepPattern {
  kick: number[];
  snare: number[];
  hatClosed: number[];
  hatOpen: number[];
  perc: number[];
  shaker: number[];
  swing: number;
}

/** 16-step velocity grids (0..1) per groove style */
export const DRUM_PATTERNS: Record<GrooveStyle, DrumStepPattern> = {
  afro_house: {
    kick:      [1.0, 0.0, 0.0, 0.0, 0.95, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.25, 0.95, 0.0, 0.0, 0.0],
    snare:     [0.0, 0.0, 0.0, 0.0, 0.55, 0.0, 0.0, 0.22, 0.0, 0.0, 0.0, 0.0, 0.6, 0.0, 0.0, 0.18],
    hatClosed: [0.0, 0.35, 0.65, 0.3, 0.0, 0.35, 0.65, 0.35, 0.0, 0.35, 0.65, 0.3, 0.0, 0.4, 0.65, 0.4],
    hatOpen:   [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.45, 0.0, 0.0, 0.0, 0.0, 0.0],
    perc:      [0.0, 0.0, 0.72, 0.0, 0.0, 0.55, 0.0, 0.78, 0.0, 0.0, 0.65, 0.0, 0.0, 0.75, 0.45, 0.0],
    shaker:    [0.5, 0.28, 0.62, 0.3, 0.52, 0.28, 0.65, 0.34, 0.5, 0.28, 0.62, 0.3, 0.55, 0.3, 0.68, 0.36],
    swing: 0.14,
  },
  disco: {
    kick:      [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.22, 0.0],
    snare:     [0.0, 0.0, 0.0, 0.0, 0.95, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.98, 0.0, 0.0, 0.25],
    hatClosed: [0.65, 0.35, 0.0, 0.35, 0.65, 0.35, 0.0, 0.35, 0.65, 0.35, 0.0, 0.35, 0.65, 0.35, 0.0, 0.45],
    hatOpen:   [0.0, 0.0, 0.85, 0.0, 0.0, 0.0, 0.85, 0.0, 0.0, 0.0, 0.88, 0.0, 0.0, 0.0, 0.9, 0.0],
    perc:      [0.0, 0.0, 0.0, 0.45, 0.0, 0.0, 0.35, 0.0, 0.0, 0.0, 0.0, 0.5, 0.0, 0.35, 0.0, 0.4],
    shaker:    [0.4, 0.22, 0.5, 0.25, 0.42, 0.22, 0.5, 0.25, 0.4, 0.22, 0.5, 0.25, 0.45, 0.25, 0.52, 0.3],
    swing: 0.08,
  },
  melodic_techno: {
    kick:      [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0],
    snare:     [0.0, 0.0, 0.0, 0.0, 0.72, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.78, 0.0, 0.0, 0.0],
    hatClosed: [0.3, 0.22, 0.55, 0.28, 0.3, 0.22, 0.55, 0.3, 0.3, 0.22, 0.55, 0.28, 0.3, 0.25, 0.6, 0.35],
    hatOpen:   [0.0, 0.0, 0.75, 0.0, 0.0, 0.0, 0.72, 0.0, 0.0, 0.0, 0.75, 0.0, 0.0, 0.0, 0.8, 0.0],
    perc:      [0.0, 0.0, 0.0, 0.55, 0.0, 0.0, 0.0, 0.0, 0.0, 0.5, 0.0, 0.0, 0.0, 0.0, 0.48, 0.0],
    shaker:    [0.25, 0.35, 0.45, 0.35, 0.25, 0.35, 0.45, 0.35, 0.25, 0.35, 0.45, 0.35, 0.25, 0.35, 0.5, 0.35],
    swing: 0.0,
  },
  live_drums: {
    kick:      [0.98, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.78, 0.0, 0.0, 0.92, 0.0, 0.0, 0.0, 0.0, 0.32],
    snare:     [0.0, 0.0, 0.0, 0.0, 0.96, 0.0, 0.0, 0.22, 0.0, 0.24, 0.0, 0.0, 0.98, 0.0, 0.0, 0.28],
    hatClosed: [0.75, 0.0, 0.55, 0.0, 0.72, 0.0, 0.52, 0.0, 0.75, 0.0, 0.55, 0.0, 0.74, 0.0, 0.0, 0.4],
    hatOpen:   [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.78, 0.0],
    perc:      [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.35, 0.0, 0.42, 0.0, 0.0],
    shaker:    [0.0, 0.0, 0.22, 0.0, 0.0, 0.0, 0.24, 0.0, 0.0, 0.0, 0.22, 0.0, 0.0, 0.0, 0.26, 0.0],
    swing: 0.16,
  },
};

export interface BassStepEvent {
  semitoneOffset: number;
  octaveShift: number;
  duration: string;
  velocity: number;
}

/**
 * Generates a 16-step bassline pattern over the active chord given vibe + pattern name.
 */
export function getBassStepEvent(
  step: number,
  chord: ParsedChord,
  vibe: BassVibe,
): BassStepEvent | null {
  const third = chord.isMinor ? 3 : 4;
  const fifth = 7;
  const seventh = chord.isMinor ? 10 : 11;

  switch (vibe) {
    case 'disco_octave': {
      // Classic bouncing disco octave bassline
      const map: Record<number, BassStepEvent> = {
        0: { semitoneOffset: 0, octaveShift: 0, duration: '8n', velocity: 0.92 },
        2: { semitoneOffset: 0, octaveShift: 1, duration: '16n', velocity: 0.78 },
        4: { semitoneOffset: 0, octaveShift: 0, duration: '8n', velocity: 0.85 },
        6: { semitoneOffset: 0, octaveShift: 1, duration: '16n', velocity: 0.8 },
        7: { semitoneOffset: fifth, octaveShift: 0, duration: '16n', velocity: 0.72 },
        8: { semitoneOffset: 0, octaveShift: 0, duration: '8n', velocity: 0.9 },
        10: { semitoneOffset: 0, octaveShift: 1, duration: '16n', velocity: 0.82 },
        12: { semitoneOffset: third, octaveShift: 0, duration: '8n', velocity: 0.8 },
        14: { semitoneOffset: fifth, octaveShift: 0, duration: '16n', velocity: 0.76 },
        15: { semitoneOffset: seventh, octaveShift: 0, duration: '16n', velocity: 0.7 },
      };
      return map[step] ?? null;
    }
    case 'rolling_techno': {
      // Driving 16th-note melodic techno rolling bass (ducked on kick)
      if (step % 4 === 0) return null; // leave space for kick punch
      const accent = step % 4 === 2 ? 0.9 : 0.68;
      const offset = step === 14 ? fifth : step === 15 ? third : 0;
      return {
        semitoneOffset: offset,
        octaveShift: step === 11 ? 1 : 0,
        duration: '16n',
        velocity: accent,
      };
    }
    case 'live_groove': {
      // Pocket funk / live studio bassline
      const map: Record<number, BassStepEvent> = {
        0: { semitoneOffset: 0, octaveShift: 0, duration: '8n.', velocity: 0.92 },
        3: { semitoneOffset: 0, octaveShift: 0, duration: '16n', velocity: 0.65 },
        6: { semitoneOffset: third, octaveShift: 0, duration: '8n', velocity: 0.78 },
        7: { semitoneOffset: fifth, octaveShift: 0, duration: '16n', velocity: 0.84 },
        10: { semitoneOffset: 0, octaveShift: 0, duration: '8n', velocity: 0.88 },
        13: { semitoneOffset: seventh, octaveShift: 0, duration: '16n', velocity: 0.72 },
        14: { semitoneOffset: 0, octaveShift: 1, duration: '8n', velocity: 0.82 },
      };
      return map[step] ?? null;
    }
    case 'sub_pulse': {
      const map: Record<number, BassStepEvent> = {
        0: { semitoneOffset: 0, octaveShift: 0, duration: '2n', velocity: 0.9 },
        8: { semitoneOffset: 0, octaveShift: 0, duration: '4n.', velocity: 0.82 },
        14: { semitoneOffset: fifth, octaveShift: 0, duration: '8n', velocity: 0.75 },
      };
      return map[step] ?? null;
    }
    case 'syncopated': {
      const map: Record<number, BassStepEvent> = {
        0: { semitoneOffset: 0, octaveShift: 0, duration: '8n', velocity: 0.92 },
        3: { semitoneOffset: fifth, octaveShift: 0, duration: '16n', velocity: 0.74 },
        6: { semitoneOffset: 0, octaveShift: 0, duration: '8n', velocity: 0.84 },
        9: { semitoneOffset: third, octaveShift: 0, duration: '16n', velocity: 0.7 },
        10: { semitoneOffset: fifth, octaveShift: 0, duration: '8n', velocity: 0.82 },
        14: { semitoneOffset: seventh, octaveShift: 0, duration: '8n', velocity: 0.76 },
      };
      return map[step] ?? null;
    }
    case 'afro_bounce':
    default: {
      // Warm Afro-house log/sub bounce
      const map: Record<number, BassStepEvent> = {
        0: { semitoneOffset: 0, octaveShift: 0, duration: '8n', velocity: 0.94 },
        3: { semitoneOffset: 0, octaveShift: 0, duration: '8n', velocity: 0.78 },
        6: { semitoneOffset: fifth, octaveShift: 0, duration: '16n', velocity: 0.72 },
        8: { semitoneOffset: 0, octaveShift: 0, duration: '8n', velocity: 0.86 },
        11: { semitoneOffset: third, octaveShift: 0, duration: '8n', velocity: 0.75 },
        14: { semitoneOffset: fifth, octaveShift: 0, duration: '8n', velocity: 0.8 },
      };
      return map[step] ?? null;
    }
  }
}

export interface HarmonyTriggerEvent {
  mode: 'chord' | 'arp';
  arpIndex?: number;
  duration: string;
  velocity: number;
}

/**
 * Determines when harmony triggers inside a 16-step bar.
 */
export function getHarmonyStepEvent(
  step: number,
  rhythm: HarmonyRhythm,
): HarmonyTriggerEvent | null {
  switch (rhythm) {
    case 'pad_sustain': {
      if (step === 0) return { mode: 'chord', duration: '1m', velocity: 0.72 };
      return null;
    }
    case 'disco_chop': {
      // Funky disco off-beat chops & anticipations
      const map: Record<number, HarmonyTriggerEvent> = {
        2: { mode: 'chord', duration: '16n', velocity: 0.78 },
        6: { mode: 'chord', duration: '8n', velocity: 0.85 },
        10: { mode: 'chord', duration: '16n', velocity: 0.74 },
        11: { mode: 'chord', duration: '16n', velocity: 0.62 },
        14: { mode: 'chord', duration: '8n', velocity: 0.86 },
      };
      return map[step] ?? null;
    }
    case 'organ_comp': {
      // Soulful Leslie organ comping
      const map: Record<number, HarmonyTriggerEvent> = {
        0: { mode: 'chord', duration: '4n.', velocity: 0.8 },
        6: { mode: 'chord', duration: '8n', velocity: 0.72 },
        10: { mode: 'chord', duration: '4n', velocity: 0.78 },
        14: { mode: 'chord', duration: '8n', velocity: 0.68 },
      };
      return map[step] ?? null;
    }
    case 'offbeat_stab': {
      if (step === 2 || step === 6 || step === 10 || step === 14) {
        return { mode: 'chord', duration: '16n', velocity: 0.76 };
      }
      return null;
    }
    case 'arpeggio': {
      if (step % 2 === 0) {
        return { mode: 'arp', arpIndex: step / 2, duration: '8n', velocity: 0.68 };
      }
      return null;
    }
    case 'afro_chords':
    default: {
      const map: Record<number, HarmonyTriggerEvent> = {
        0: { mode: 'chord', duration: '4n.', velocity: 0.78 },
        6: { mode: 'chord', duration: '4n', velocity: 0.72 },
        12: { mode: 'chord', duration: '4n', velocity: 0.68 },
      };
      return map[step] ?? null;
    }
  }
}

/**
 * Default groove presets when switching top-level style via compose.set_style
 */
export const STYLE_DEFAULTS: Record<
  GrooveStyle,
  {
    drumKit: DrumKit;
    bassVibe: BassVibe;
    harmonyRhythm: HarmonyRhythm;
    suggestedBpm: number;
  }
> = {
  afro_house: {
    drumKit: 'afro_perc',
    bassVibe: 'afro_bounce',
    harmonyRhythm: 'afro_chords',
    suggestedBpm: 122,
  },
  disco: {
    drumKit: 'disco_vintage',
    bassVibe: 'disco_octave',
    harmonyRhythm: 'disco_chop',
    suggestedBpm: 120,
  },
  melodic_techno: {
    drumKit: 'techno_punch',
    bassVibe: 'rolling_techno',
    harmonyRhythm: 'arpeggio',
    suggestedBpm: 126,
  },
  live_drums: {
    drumKit: 'acoustic_live',
    bassVibe: 'live_groove',
    harmonyRhythm: 'organ_comp',
    suggestedBpm: 112,
  },
};

export function normalizeDuration(duration: string | number): string | number {
  if (typeof duration === 'number') {
    if (!Number.isFinite(duration) || duration <= 0) return '8n';
    if (duration <= 0.25) return '16n';
    if (duration <= 0.5) return '8n';
    if (duration <= 0.75) return '8n.';
    if (duration <= 1.0) return '4n';
    if (duration <= 1.5) return '4n.';
    if (duration <= 2.0) return '2n';
    return '1m';
  }
  const clean = duration.trim();
  if (/^(1m|2n\.?|4n\.?|8n\.?|16n\.?|32n|4t|8t)$/.test(clean)) {
    return clean;
  }
  return '8n';
}

export function isValidToneNote(note: string): boolean {
  return /^[A-Ga-g][#b]?[1-7]$/.test(note.trim());
}
