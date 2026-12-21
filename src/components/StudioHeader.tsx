import { AudioWaveform, Play, Square, Volume2, Cpu } from 'lucide-react';
import type { HealthStatus, StudioState, TransportTelemetry } from '../types/studio';

interface StudioHeaderProps {
  state: StudioState;
  telemetry: TransportTelemetry;
  health: HealthStatus | null;
  demoMode: boolean;
  onPlay: () => void;
  onStop: () => void;
  onBpmStep: (delta: number) => void;
  onMasterVolumeChange: (db: number) => void;
  onToggleDemoMode: () => void;
}

const STYLE_LABELS: Record<string, string> = {
  afro_house: 'AFRO HOUSE',
  disco: 'DISCO',
  melodic_techno: 'MELODIC TECHNO',
  live_drums: 'LIVE DRUMS',
};

export function StudioHeader({
  state,
  telemetry,
  health,
  demoMode,
  onPlay,
  onStop,
  onBpmStep,
  onMasterVolumeChange,
  onToggleDemoMode,
}: StudioHeaderProps) {
  const apiReady = Boolean(health?.apiKeyConfigured);
  const modelLabel = demoMode ? 'offline-demo' : health?.model || 'gemini-helium';

  return (
    <header className="studio-header">
      <div className="brand-group">
        <div className="brand-mark" aria-hidden="true">
          <AudioWaveform size={18} strokeWidth={2.2} />
        </div>
        <div>
          <h1 className="brand-title">Helium Studio</h1>
          <p className="brand-subtitle">Voice-Controlled Web Audio DAW</p>
        </div>
      </div>

      <div className="transport-group">
        <div className="transport-buttons" role="group" aria-label="Transport Controls">
          <button
            id="btn-transport-play"
            type="button"
            className={`btn-transport ${telemetry.isPlaying ? 'is-playing' : ''}`}
            onClick={onPlay}
            aria-pressed={telemetry.isPlaying}
          >
            <Play size={14} fill="currentColor" />
            <span>{telemetry.isPlaying ? 'PLAYING' : 'PLAY'}</span>
          </button>
          <button
            id="btn-transport-stop"
            type="button"
            className="btn-transport"
            onClick={onStop}
            disabled={!telemetry.isPlaying}
          >
            <Square size={13} fill="currentColor" />
            <span>STOP</span>
          </button>
        </div>

        <div className="lcd-readout" aria-label="Transport Readout">
          <div className="lcd-metric">
            <span className="lcd-label">BAR : BEAT : STEP</span>
            <span className="lcd-value is-amber">
              {String(telemetry.bar).padStart(2, '0')}:{telemetry.beat}:
              {String(telemetry.step).padStart(2, '0')}
            </span>
          </div>

          <div className="lcd-divider" />

          <div className="lcd-metric">
            <span className="lcd-label">TEMPO</span>
            <div className="bpm-stepper">
              <button
                id="btn-bpm-dec"
                type="button"
                className="btn-step"
                onClick={() => onBpmStep(-2)}
                aria-label="Decrease BPM by 2"
              >
                -
              </button>
              <span className="lcd-value">{state.bpm} BPM</span>
              <button
                id="btn-bpm-inc"
                type="button"
                className="btn-step"
                onClick={() => onBpmStep(2)}
                aria-label="Increase BPM by 2"
              >
                +
              </button>
            </div>
          </div>

          <div className="lcd-divider" />

          <div className="lcd-metric">
            <span className="lcd-label">GROOVE</span>
            <span className="lcd-value">{STYLE_LABELS[state.style] ?? state.style}</span>
          </div>
        </div>
      </div>

      <div className="header-right">
        <div className="master-volume">
          <Volume2 size={14} color="var(--text-muted)" aria-hidden="true" />
          <label htmlFor="master-volume-slider">MASTER</label>
          <input
            id="master-volume-slider"
            type="range"
            className="studio-slider"
            style={{ width: 88 }}
            min={-36}
            max={3}
            step={1}
            value={state.masterVolumeDb}
            onChange={(e) => onMasterVolumeChange(Number(e.target.value))}
          />
          <span>
            {state.masterVolumeDb > 0 ? `+${state.masterVolumeDb}` : state.masterVolumeDb} dB
          </span>
        </div>

        <button
          id="btn-toggle-demo-mode"
          type="button"
          className={`btn-mode-toggle ${demoMode ? 'is-active' : ''}`}
          onClick={onToggleDemoMode}
          title="Toggle local offline command parser for testing without a GEMINI_API_KEY"
        >
          <Cpu size={13} />
          <span>{demoMode ? 'DEMO PARSER ON' : 'LIVE HELIUM'}</span>
        </button>

        <div className="status-chip" id="api-health-status" title={health?.message || 'Checking server proxy'}>
          <span
            className={`led-dot ${
              demoMode ? 'is-cyan' : apiReady ? 'is-ready' : 'is-warn'
            }`}
          />
          <span>{modelLabel}</span>
        </div>
      </div>
    </header>
  );
}
