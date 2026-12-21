import { useEffect, useState, type FormEvent } from 'react';
import { Mic, Plus, Sliders, Sparkles, Square, X } from 'lucide-react';
import { studioAudioEngine } from '../audio/StudioAudioEngine';
import type { VocalRecorderPhase } from '../hooks/useVocalRecorder';
import type {
  CustomInstrument,
  CustomTrackPattern,
  DrumKit,
  GrooveStyle,
  HarmonyPreset,
  LeadPreset,
  StudioAction,
  StudioState,
  TrackId,
  TransportTelemetry,
  VocalVoiceName,
} from '../types/studio';

interface TrackMixerProps {
  state: StudioState;
  telemetry: TransportTelemetry;
  vocalRecPhase: VocalRecorderPhase;
  vocalRecCountIn: number;
  vocalRecProgress: number;
  vocalRecError: string | null;
  ttsBusy: boolean;
  ttsError: string | null;
  onStartVocalLoop: (bars: 2 | 4) => void;
  onCancelVocalLoop: () => void;
  onGenerateAiVocal: (phrase: string, voice: VocalVoiceName, bars: 2 | 4) => void;
  onTrackMute: (track: TrackId, muted: boolean) => void;
  onTrackSolo: (track: TrackId, solo: boolean) => void;
  onTrackVolume: (track: TrackId, volumeDb: number) => void;
  onCustomTrackMute: (id: string, muted: boolean) => void;
  onCustomTrackSolo: (id: string, solo: boolean) => void;
  onCustomTrackVolume: (id: string, volumeDb: number) => void;
  onCustomTrackPattern: (id: string, pattern: CustomTrackPattern) => void;
  onVocalTrackMute: (id: string, muted: boolean) => void;
  onVocalTrackSolo: (id: string, solo: boolean) => void;
  onVocalTrackVolume: (id: string, volumeDb: number) => void;
  onVocalTrackPitch: (id: string, semitones: number) => void;
  onVocalTrackFxWet: (id: string, wet: boolean) => void;
  onVocalTrackRemove: (id: string) => void;
  onBassFilter: (cutoffHz: number, resonance: number) => void;
  onLeadActiveChange: (active: boolean) => void;
  onQuickAction: (action: StudioAction, label: string) => void;
}

const CUSTOM_INSTRUMENT_OPTIONS: Array<{ value: CustomInstrument; label: string }> = [
  { value: 'vocal_choir', label: 'Vocal Choir' },
  { value: 'funk_guitar', label: 'Funk Guitar' },
  { value: 'arpeggiator', label: 'Arpeggiator' },
  { value: 'strings_pad', label: 'Warm Strings' },
  { value: 'brass_stabs', label: 'Brass Stabs' },
  { value: 'percussion', label: 'Percussion' },
  { value: 'counter_melody', label: 'Counter Lead' },
];

const TTS_VOICE_OPTIONS: VocalVoiceName[] = ['Kore', 'Aoede', 'Puck', 'Fenrir', 'Charon', 'Zephyr'];

export function TrackMixer({
  state,
  telemetry,
  vocalRecPhase,
  vocalRecCountIn,
  vocalRecProgress,
  vocalRecError,
  ttsBusy,
  ttsError,
  onStartVocalLoop,
  onCancelVocalLoop,
  onGenerateAiVocal,
  onTrackMute,
  onTrackSolo,
  onTrackVolume,
  onCustomTrackMute,
  onCustomTrackSolo,
  onCustomTrackVolume,
  onCustomTrackPattern,
  onVocalTrackMute,
  onVocalTrackSolo,
  onVocalTrackVolume,
  onVocalTrackPitch,
  onVocalTrackFxWet,
  onVocalTrackRemove,
  onBassFilter,
  onLeadActiveChange,
  onQuickAction,
}: TrackMixerProps) {
  const [levels, setLevels] = useState<Record<TrackId, number>>({
    drums: 0,
    bass: 0,
    harmony: 0,
    lead: 0,
  });
  const [customLevels, setCustomLevels] = useState<Record<string, number>>({});
  const [vocalLevels, setVocalLevels] = useState<Record<string, number>>({});
  const [newInstrument, setNewInstrument] = useState<CustomInstrument>('vocal_choir');
  const [vocalBars, setVocalBars] = useState<2 | 4>(2);
  const [ttsPhrase, setTtsPhrase] = useState('');
  const [ttsVoice, setTtsVoice] = useState<VocalVoiceName>('Kore');

  useEffect(() => {
    let rafId = 0;
    let lastUpdate = 0;
    const tick = (ts: number) => {
      if (ts - lastUpdate >= 48) {
        lastUpdate = ts;
        setLevels(studioAudioEngine.getTrackLevels());
        setCustomLevels(studioAudioEngine.getCustomTrackLevels());
        setVocalLevels(studioAudioEngine.getVocalTrackLevels());
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const anySolo =
    (Object.values(state.tracks) as Array<{ solo: boolean }>).some((t) => t.solo) ||
    state.customTracks.some((t) => t.solo) ||
    state.vocalTracks.some((v) => v.solo);

  const isTrackAudible = (id: TrackId) =>
    !state.tracks[id].muted && (!anySolo || state.tracks[id].solo);

  const isDynamicAudible = (muted: boolean, solo: boolean) => !muted && (!anySolo || solo);

  const totalTrackCount = 4 + state.customTracks.length + state.vocalTracks.length;

  const handleAddTrack = () => {
    const opt = CUSTOM_INSTRUMENT_OPTIONS.find((o) => o.value === newInstrument);
    const label = opt?.label || 'New Track';
    onQuickAction(
      {
        type: 'tracks.add',
        params: {
          name: label,
          instrument: newInstrument,
        },
      },
      `Add Track -> ${label}`,
    );
  };

  const handleTtsSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = ttsPhrase.trim();
    if (!trimmed || ttsBusy) return;
    onGenerateAiVocal(trimmed, ttsVoice, vocalBars === 2 ? 2 : 4);
    setTtsPhrase('');
  };

  const isVocalRecActive = vocalRecPhase !== 'idle';

  return (
    <section className="rack-panel" aria-label="Multi-Track Synthesizer Mixer">
      <div className="rack-header">
        <h2 className="rack-title">
          <Sliders size={13} color="var(--amber)" />
          <span>{totalTrackCount}-Track Studio Channel Rack</span>
        </h2>

        <div className="rack-add-controls">
          <select
            id="select-new-track-instrument"
            aria-label="New track instrument"
            className="studio-select"
            style={{ width: 132, height: 26, fontSize: 11 }}
            value={newInstrument}
            onChange={(e) => setNewInstrument(e.target.value as CustomInstrument)}
          >
            {CUSTOM_INSTRUMENT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <button
            id="btn-add-track"
            type="button"
            className="btn-add-track"
            disabled={state.customTracks.length >= 6}
            onClick={handleAddTrack}
            title="Add a new harmonized synthesizer or vocal choir track (quantized to next bar)"
          >
            <Plus size={12} />
            <span>ADD TRACK</span>
          </button>
        </div>
      </div>

      {/* Vocal Studio Toolbar: Live Vocal Loop Recorder + Gemini TTS AI Vocal Drops */}
      <div className="vocal-studio-bar" aria-label="Vocal Studio Controls">
        <div className="vocal-rec-group">
          <select
            id="select-vocal-bars"
            aria-label="Vocal loop length in bars"
            className="studio-select"
            style={{ width: 78, height: 28, fontSize: 11 }}
            value={vocalBars}
            disabled={isVocalRecActive}
            onChange={(e) => setVocalBars(Number(e.target.value) === 4 ? 4 : 2)}
          >
            <option value={2}>2 Bars</option>
            <option value={4}>4 Bars</option>
          </select>

          <button
            id="btn-record-vocal-loop"
            type="button"
            className={`btn-vocal-rec ${isVocalRecActive ? 'is-live' : ''}`}
            onClick={() => (isVocalRecActive ? onCancelVocalLoop() : onStartVocalLoop(vocalBars))}
            title="1-bar count-in then record a live synchronized vocal loop with studio FX"
          >
            {isVocalRecActive ? <Square size={12} /> : <Mic size={13} />}
            <span>
              {vocalRecPhase === 'count_in'
                ? `COUNT-IN ${vocalRecCountIn}... (CANCEL)`
                : vocalRecPhase === 'recording'
                  ? `REC VOCAL ${Math.round(vocalRecProgress * 100)}%`
                  : vocalRecPhase === 'processing'
                    ? 'LOADING LOOP...'
                    : 'REC VOCAL LOOP'}
            </span>
          </button>
        </div>

        <form className="vocal-tts-form" onSubmit={handleTtsSubmit}>
          <input
            id="input-ai-vocal-phrase"
            type="text"
            className="vocal-tts-input"
            value={ttsPhrase}
            onChange={(e) => setTtsPhrase(e.target.value)}
            placeholder='AI Vocal Drop phrase... e.g. "Feel the rhythm in your soul"'
            maxLength={140}
            autoComplete="off"
          />
          <select
            id="select-ai-vocal-voice"
            aria-label="AI Vocal Voice"
            className="studio-select"
            style={{ width: 88, height: 28, fontSize: 11 }}
            value={ttsVoice}
            onChange={(e) => setTtsVoice(e.target.value as VocalVoiceName)}
          >
            {TTS_VOICE_OPTIONS.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
          <button
            id="btn-generate-ai-vocal"
            type="submit"
            className="btn-vocal-tts"
            disabled={ttsBusy || !ttsPhrase.trim()}
            title="Synthesize an AI house vocal drop via Gemini TTS and loop it in sync"
          >
            <Sparkles size={12} />
            <span>{ttsBusy ? 'GENERATING...' : 'AI VOCAL'}</span>
          </button>
        </form>
      </div>

      {(vocalRecError || ttsError) && (
        <div className="vocal-error-strip" role="alert">
          {vocalRecError || ttsError}
        </div>
      )}

      <div className="track-grid">
        {/* Track 1: Drums */}
        <article className={`track-strip ${!isTrackAudible('drums') ? 'is-muted' : ''}`}>
          <div className="track-head">
            <div className="track-name-wrap">
              <span className="track-index">01</span>
              <h3 className="track-name">Drums</h3>
            </div>
            <div className="track-ms-buttons">
              <button
                id="btn-mute-drums"
                type="button"
                className={`btn-ms ${state.tracks.drums.muted ? 'is-mute-on' : ''}`}
                onClick={() => onTrackMute('drums', !state.tracks.drums.muted)}
                aria-label="Mute Drums"
              >
                M
              </button>
              <button
                id="btn-solo-drums"
                type="button"
                className={`btn-ms ${state.tracks.drums.solo ? 'is-solo-on' : ''}`}
                onClick={() => onTrackSolo('drums', !state.tracks.drums.solo)}
                aria-label="Solo Drums"
              >
                S
              </button>
            </div>
          </div>

          <div className="meter-bar-track" aria-hidden="true">
            <div className="meter-bar-fill" style={{ width: `${Math.round(levels.drums * 100)}%` }} />
          </div>

          <div className="track-control-group">
            <label className="track-control-label" htmlFor="select-drum-style">
              <span>Groove Style</span>
            </label>
            <select
              id="select-drum-style"
              className="studio-select"
              value={state.style}
              onChange={(e) =>
                onQuickAction(
                  { type: 'compose.set_style', params: { style: e.target.value as GrooveStyle } },
                  `Style -> ${e.target.value}`,
                )
              }
            >
              <option value="afro_house">afro_house</option>
              <option value="disco">disco</option>
              <option value="melodic_techno">melodic_techno</option>
              <option value="live_drums">live_drums</option>
            </select>
          </div>

          <div className="track-control-group">
            <label className="track-control-label" htmlFor="select-drum-kit">
              <span>Drum Kit</span>
            </label>
            <select
              id="select-drum-kit"
              className="studio-select"
              value={state.drumKit}
              onChange={(e) =>
                onQuickAction(
                  { type: 'drums.set_kit', params: { kit: e.target.value as DrumKit } },
                  `Drum Kit -> ${e.target.value}`,
                )
              }
            >
              <option value="afro_perc">afro_perc</option>
              <option value="disco_vintage">disco_vintage</option>
              <option value="techno_punch">techno_punch</option>
              <option value="acoustic_live">acoustic_live</option>
              <option value="808">808</option>
              <option value="909">909</option>
            </select>
          </div>

          <div className="track-control-group" style={{ marginTop: 'auto' }}>
            <div className="track-control-label">
              <span>Level</span>
              <span>{state.tracks.drums.volumeDb} dB</span>
            </div>
            <input
              id="slider-vol-drums"
              type="range"
              className="studio-slider"
              min={-30}
              max={6}
              step={1}
              value={state.tracks.drums.volumeDb}
              onChange={(e) => onTrackVolume('drums', Number(e.target.value))}
            />
          </div>
        </article>

        {/* Track 2: Bassline */}
        <article className={`track-strip ${!isTrackAudible('bass') ? 'is-muted' : ''}`}>
          <div className="track-head">
            <div className="track-name-wrap">
              <span className="track-index">02</span>
              <h3 className="track-name">Bassline</h3>
            </div>
            <div className="track-ms-buttons">
              <button
                id="btn-mute-bass"
                type="button"
                className={`btn-ms ${state.tracks.bass.muted ? 'is-mute-on' : ''}`}
                onClick={() => onTrackMute('bass', !state.tracks.bass.muted)}
                aria-label="Mute Bassline"
              >
                M
              </button>
              <button
                id="btn-solo-bass"
                type="button"
                className={`btn-ms ${state.tracks.bass.solo ? 'is-solo-on' : ''}`}
                onClick={() => onTrackSolo('bass', !state.tracks.bass.solo)}
                aria-label="Solo Bassline"
              >
                S
              </button>
            </div>
          </div>

          <div className="meter-bar-track" aria-hidden="true">
            <div className="meter-bar-fill" style={{ width: `${Math.round(levels.bass * 100)}%` }} />
          </div>

          <div className="track-control-group">
            <div className="track-control-label">
              <span>Filter Cutoff</span>
              <span>{Math.round(state.bass.cutoffHz)} Hz</span>
            </div>
            <input
              id="slider-bass-cutoff"
              type="range"
              className="studio-slider"
              min={100}
              max={3200}
              step={20}
              value={state.bass.cutoffHz}
              onChange={(e) => onBassFilter(Number(e.target.value), state.bass.resonance)}
            />
          </div>

          <div className="track-control-group">
            <div className="track-control-label">
              <span>Resonance (Q)</span>
              <span>{state.bass.resonance.toFixed(1)}</span>
            </div>
            <input
              id="slider-bass-resonance"
              type="range"
              className="studio-slider"
              min={0.5}
              max={12}
              step={0.5}
              value={state.bass.resonance}
              onChange={(e) => onBassFilter(state.bass.cutoffHz, Number(e.target.value))}
            />
          </div>

          <div className="fx-tag-row">
            <span className="fx-tag">{state.bass.preset}</span>
            <span className="fx-tag is-cyan">{state.bass.vibe}</span>
          </div>

          <div className="track-control-group" style={{ marginTop: 'auto' }}>
            <div className="track-control-label">
              <span>Level</span>
              <span>{state.tracks.bass.volumeDb} dB</span>
            </div>
            <input
              id="slider-vol-bass"
              type="range"
              className="studio-slider"
              min={-30}
              max={6}
              step={1}
              value={state.tracks.bass.volumeDb}
              onChange={(e) => onTrackVolume('bass', Number(e.target.value))}
            />
          </div>
        </article>

        {/* Track 3: Harmony / Chords */}
        <article className={`track-strip ${!isTrackAudible('harmony') ? 'is-muted' : ''}`}>
          <div className="track-head">
            <div className="track-name-wrap">
              <span className="track-index">03</span>
              <h3 className="track-name">Harmony</h3>
            </div>
            <div className="track-ms-buttons">
              <button
                id="btn-mute-harmony"
                type="button"
                className={`btn-ms ${state.tracks.harmony.muted ? 'is-mute-on' : ''}`}
                onClick={() => onTrackMute('harmony', !state.tracks.harmony.muted)}
                aria-label="Mute Harmony"
              >
                M
              </button>
              <button
                id="btn-solo-harmony"
                type="button"
                className={`btn-ms ${state.tracks.harmony.solo ? 'is-solo-on' : ''}`}
                onClick={() => onTrackSolo('harmony', !state.tracks.harmony.solo)}
                aria-label="Solo Harmony"
              >
                S
              </button>
            </div>
          </div>

          <div className="meter-bar-track" aria-hidden="true">
            <div
              className="meter-bar-fill"
              style={{ width: `${Math.round(levels.harmony * 100)}%` }}
            />
          </div>

          <div className="track-control-group">
            <label className="track-control-label" htmlFor="select-harmony-preset">
              <span>Voice Engine</span>
            </label>
            <select
              id="select-harmony-preset"
              className="studio-select"
              value={state.harmony.preset}
              onChange={(e) => {
                const preset = e.target.value as HarmonyPreset;
                const fx =
                  preset === 'organ_leslie'
                    ? ['leslie', 'phaser', 'reverb']
                    : preset === 'warm_pad'
                      ? ['chorus', 'reverb']
                      : preset === 'pluck'
                        ? ['delay', 'reverb']
                        : ['chorus', 'reverb'];
                onQuickAction(
                  { type: 'voice_engine', params: { track: 'harmony', preset, effects: fx } },
                  `Harmony Voice -> ${preset}`,
                );
              }}
            >
              <option value="organ_leslie">organ_leslie</option>
              <option value="warm_pad">warm_pad</option>
              <option value="rhodes">rhodes</option>
              <option value="pluck">pluck</option>
            </select>
          </div>

          <div className="fx-tag-row">
            <span className="fx-tag">{state.harmony.rhythm}</span>
            <span className="fx-tag">{state.harmony.voicings}</span>
            {state.harmony.effects.slice(0, 3).map((fx) => (
              <span key={fx} className="fx-tag is-cyan">
                {fx}
              </span>
            ))}
          </div>

          <div className="track-control-group" style={{ marginTop: 'auto' }}>
            <div className="track-control-label">
              <span>Level</span>
              <span>{state.tracks.harmony.volumeDb} dB</span>
            </div>
            <input
              id="slider-vol-harmony"
              type="range"
              className="studio-slider"
              min={-30}
              max={6}
              step={1}
              value={state.tracks.harmony.volumeDb}
              onChange={(e) => onTrackVolume('harmony', Number(e.target.value))}
            />
          </div>
        </article>

        {/* Track 4: Lead / Melody */}
        <article className={`track-strip ${!isTrackAudible('lead') ? 'is-muted' : ''}`}>
          <div className="track-head">
            <div className="track-name-wrap">
              <span className="track-index">04</span>
              <h3 className="track-name">Lead</h3>
            </div>
            <div className="track-ms-buttons">
              <button
                id="btn-mute-lead"
                type="button"
                className={`btn-ms ${state.tracks.lead.muted ? 'is-mute-on' : ''}`}
                onClick={() => onTrackMute('lead', !state.tracks.lead.muted)}
                aria-label="Mute Lead"
              >
                M
              </button>
              <button
                id="btn-solo-lead"
                type="button"
                className={`btn-ms ${state.tracks.lead.solo ? 'is-solo-on' : ''}`}
                onClick={() => onTrackSolo('lead', !state.tracks.lead.solo)}
                aria-label="Solo Lead"
              >
                S
              </button>
            </div>
          </div>

          <div className="meter-bar-track" aria-hidden="true">
            <div className="meter-bar-fill" style={{ width: `${Math.round(levels.lead * 100)}%` }} />
          </div>

          <div className="track-control-group">
            <label className="track-control-label" htmlFor="select-lead-preset">
              <span>Lead Synth</span>
            </label>
            <select
              id="select-lead-preset"
              className="studio-select"
              value={state.lead.preset}
              onChange={(e) => {
                const preset = e.target.value as LeadPreset;
                onQuickAction(
                  {
                    type: 'voice_engine',
                    params: {
                      track: 'lead',
                      preset,
                      effects:
                        preset === 'organ_lead'
                          ? ['leslie', 'phaser', 'reverb']
                          : ['delay', 'reverb'],
                    },
                  },
                  `Lead Synth -> ${preset}`,
                );
              }}
            >
              <option value="bell_synth">bell_synth</option>
              <option value="analog_lead">analog_lead</option>
              <option value="flute_synth">flute_synth</option>
              <option value="acid_lead">acid_lead</option>
              <option value="organ_lead">organ_lead</option>
            </select>
          </div>

          <div className="fx-tag-row">
            <button
              id="btn-toggle-lead-seq"
              type="button"
              className="fx-tag is-cyan"
              style={{ cursor: 'pointer' }}
              onClick={() => onLeadActiveChange(!state.lead.active)}
            >
              {state.lead.active ? `MELODY ON (${state.lead.melody.length} notes)` : 'MELODY PAUSED'}
            </button>
          </div>

          <div className="track-control-group" style={{ marginTop: 'auto' }}>
            <div className="track-control-label">
              <span>Level</span>
              <span>{state.tracks.lead.volumeDb} dB</span>
            </div>
            <input
              id="slider-vol-lead"
              type="range"
              className="studio-slider"
              min={-30}
              max={6}
              step={1}
              value={state.tracks.lead.volumeDb}
              onChange={(e) => onTrackVolume('lead', Number(e.target.value))}
            />
          </div>
        </article>

        {/* Dynamically Added Custom Tracks (05, 06, ...) */}
        {state.customTracks.map((track, idx) => (
          <article
            key={track.id}
            className={`track-strip is-custom ${
              !isDynamicAudible(track.muted, track.solo) ? 'is-muted' : ''
            }`}
          >
            <div className="track-head">
              <div className="track-name-wrap">
                <span className="track-index">{String(5 + idx).padStart(2, '0')}</span>
                <h3 className="track-name" title={track.name}>
                  {track.name}
                </h3>
              </div>
              <div className="track-ms-buttons">
                <button
                  type="button"
                  className={`btn-ms ${track.muted ? 'is-mute-on' : ''}`}
                  onClick={() => onCustomTrackMute(track.id, !track.muted)}
                  aria-label={`Mute ${track.name}`}
                >
                  M
                </button>
                <button
                  type="button"
                  className={`btn-ms ${track.solo ? 'is-solo-on' : ''}`}
                  onClick={() => onCustomTrackSolo(track.id, !track.solo)}
                  aria-label={`Solo ${track.name}`}
                >
                  S
                </button>
                <button
                  type="button"
                  className="btn-ms btn-remove-track"
                  onClick={() =>
                    onQuickAction(
                      { type: 'tracks.remove', params: { target: track.id } },
                      `Remove Track -> ${track.name}`,
                    )
                  }
                  aria-label={`Remove ${track.name}`}
                  title={`Remove ${track.name} on next bar`}
                >
                  <X size={11} />
                </button>
              </div>
            </div>

            <div className="meter-bar-track" aria-hidden="true">
              <div
                className="meter-bar-fill"
                style={{ width: `${Math.round((customLevels[track.id] ?? 0) * 100)}%` }}
              />
            </div>

            <div className="track-control-group">
              <label className="track-control-label" htmlFor={`select-pattern-${track.id}`}>
                <span>Pattern</span>
              </label>
              <select
                id={`select-pattern-${track.id}`}
                className="studio-select"
                value={track.pattern}
                onChange={(e) =>
                  onCustomTrackPattern(track.id, e.target.value as CustomTrackPattern)
                }
              >
                <option value="choir_swell">choir_swell</option>
                <option value="vocal_chops">vocal_chops</option>
                <option value="arp_up">arp_up</option>
                <option value="arp_down">arp_down</option>
                <option value="arp_bounce">arp_bounce</option>
                <option value="sustain_swell">sustain_swell</option>
                <option value="funk_16th">funk_16th</option>
                <option value="offbeat_stabs">offbeat_stabs</option>
                <option value="poly_perc">poly_perc</option>
                <option value="melodic_counter">melodic_counter</option>
              </select>
            </div>

            <div className="fx-tag-row">
              <span className="fx-tag">{track.instrument}</span>
              {track.effects.slice(0, 2).map((fx) => (
                <span key={fx} className="fx-tag is-cyan">
                  {fx}
                </span>
              ))}
            </div>

            <div className="track-control-group" style={{ marginTop: 'auto' }}>
              <div className="track-control-label">
                <span>Level</span>
                <span>{track.volumeDb} dB</span>
              </div>
              <input
                type="range"
                className="studio-slider"
                min={-30}
                max={6}
                step={1}
                value={track.volumeDb}
                onChange={(e) => onCustomTrackVolume(track.id, Number(e.target.value))}
              />
            </div>
          </article>
        ))}

        {/* Live Recorded & AI Gemini TTS Vocal Audio Tracks */}
        {state.vocalTracks.map((vocal, idx) => (
          <article
            key={vocal.id}
            className={`track-strip is-vocal ${
              !isDynamicAudible(vocal.muted, vocal.solo) ? 'is-muted' : ''
            }`}
          >
            <div className="track-head">
              <div className="track-name-wrap">
                <span className="track-index">
                  {String(5 + state.customTracks.length + idx).padStart(2, '0')}
                </span>
                <h3 className="track-name" title={vocal.name}>
                  {vocal.name}
                </h3>
              </div>
              <div className="track-ms-buttons">
                <button
                  type="button"
                  className={`btn-ms ${vocal.muted ? 'is-mute-on' : ''}`}
                  onClick={() => onVocalTrackMute(vocal.id, !vocal.muted)}
                  aria-label={`Mute ${vocal.name}`}
                >
                  M
                </button>
                <button
                  type="button"
                  className={`btn-ms ${vocal.solo ? 'is-solo-on' : ''}`}
                  onClick={() => onVocalTrackSolo(vocal.id, !vocal.solo)}
                  aria-label={`Solo ${vocal.name}`}
                >
                  S
                </button>
                <button
                  type="button"
                  className="btn-ms btn-remove-track"
                  onClick={() => onVocalTrackRemove(vocal.id)}
                  aria-label={`Remove ${vocal.name}`}
                  title={`Remove ${vocal.name}`}
                >
                  <X size={11} />
                </button>
              </div>
            </div>

            <div className="meter-bar-track" aria-hidden="true">
              <div
                className="meter-bar-fill"
                style={{ width: `${Math.round((vocalLevels[vocal.id] ?? 0) * 100)}%` }}
              />
            </div>

            <div className="fx-tag-row">
              <span className={`fx-tag ${vocal.source === 'recorded' ? 'is-coral' : 'is-cyan'}`}>
                {vocal.source === 'recorded' ? 'LIVE VOCAL' : 'AI VOCAL'}
              </span>
              <span className="fx-tag">{vocal.bars} BARS</span>
              <button
                type="button"
                className={`fx-tag ${vocal.fxWet ? 'is-emerald' : ''}`}
                style={{ cursor: 'pointer' }}
                onClick={() => onVocalTrackFxWet(vocal.id, !vocal.fxWet)}
                title="Toggle Studio Vocal Reverb + Delay FX"
              >
                {vocal.fxWet ? 'FX: WET' : 'FX: DRY'}
              </button>
            </div>

            {vocal.phrase && (
              <div className="vocal-phrase-preview" title={vocal.phrase}>
                &ldquo;{vocal.phrase}&rdquo;
              </div>
            )}

            <div className="track-control-group">
              <div className="track-control-label">
                <span>Pitch Shift</span>
                <span>
                  {vocal.pitchSemitones > 0 ? `+${vocal.pitchSemitones}` : vocal.pitchSemitones} st
                </span>
              </div>
              <input
                type="range"
                className="studio-slider"
                min={-12}
                max={12}
                step={1}
                value={vocal.pitchSemitones}
                onChange={(e) => onVocalTrackPitch(vocal.id, Number(e.target.value))}
              />
            </div>

            <div className="track-control-group" style={{ marginTop: 'auto' }}>
              <div className="track-control-label">
                <span>Level</span>
                <span>{vocal.volumeDb} dB</span>
              </div>
              <input
                type="range"
                className="studio-slider"
                min={-30}
                max={6}
                step={1}
                value={vocal.volumeDb}
                onChange={(e) => onVocalTrackVolume(vocal.id, Number(e.target.value))}
              />
            </div>
          </article>
        ))}
      </div>

      {/* 16-Step Sequencer Playhead */}
      <div className="step-leds" aria-label="16-Step Bar Playhead">
        {Array.from({ length: 16 }, (_, idx) => {
          const isCurrent = telemetry.isPlaying && telemetry.step === idx + 1;
          const isBeat = idx % 4 === 0;
          return (
            <div
              key={idx}
              className={`step-led ${isBeat ? 'is-beat-mark' : ''} ${isCurrent ? 'is-active' : ''}`}
            />
          );
        })}
      </div>
    </section>
  );
}
