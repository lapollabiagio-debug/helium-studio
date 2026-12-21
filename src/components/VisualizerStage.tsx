import { useEffect, useRef, useState } from 'react';
import { Activity, Clock } from 'lucide-react';
import { studioAudioEngine } from '../audio/StudioAudioEngine';
import type { StudioState, TransportTelemetry } from '../types/studio';

interface VisualizerStageProps {
  state: StudioState;
  telemetry: TransportTelemetry;
}

type VisualizerMode = 'hybrid' | 'spectrum' | 'waveform';

export function VisualizerStage({ state, telemetry }: VisualizerStageProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [vizMode, setVizMode] = useState<VisualizerMode>('hybrid');
  const isPlayingRef = useRef(telemetry.isPlaying);
  const vizModeRef = useRef<VisualizerMode>(vizMode);
  const stepRef = useRef(telemetry.step);

  useEffect(() => {
    isPlayingRef.current = telemetry.isPlaying;
    vizModeRef.current = vizMode;
    stepRef.current = telemetry.step;
  }, [telemetry.isPlaying, telemetry.step, vizMode]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const peakHold = new Float32Array(48).fill(0);

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);

    const render = () => {
      const rect = canvas.getBoundingClientRect();
      const width = rect.width;
      const height = rect.height;

      // Subtle dark console backdrop
      ctx.fillStyle = '#0c0e12';
      ctx.fillRect(0, 0, width, height);

      // Subtle horizontal center reference line
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, height * 0.5);
      ctx.lineTo(width, height * 0.5);
      ctx.stroke();

      const fft = studioAudioEngine.getFFTData();
      const wave = studioAudioEngine.getWaveformData();
      const playing = isPlayingRef.current;
      const mode = vizModeRef.current;

      // 1. Spectrum Bars
      if (mode === 'hybrid' || mode === 'spectrum') {
        const barCount = 48;
        const gap = 3;
        const paddingX = 16;
        const usableW = Math.max(1, width - paddingX * 2);
        const barW = Math.max(2, (usableW - gap * (barCount - 1)) / barCount);
        const baselineY = height - 14;
        const maxBarH = height - 38;

        for (let i = 0; i < barCount; i += 1) {
          const bin = Math.min(fft.length - 1, Math.floor((i / barCount) * (fft.length * 0.85)));
          const db = fft[bin] ?? -100;
          const norm = playing ? Math.max(0, Math.min(1, (db + 88) / 76)) : 0.02;

          // Smooth peak hold decay
          if (norm > peakHold[i]) {
            peakHold[i] = norm;
          } else {
            peakHold[i] = Math.max(0.015, peakHold[i] - 0.014);
          }

          const barH = Math.max(2, norm * maxBarH);
          const x = paddingX + i * (barW + gap);
          const y = baselineY - barH;

          const grad = ctx.createLinearGradient(0, baselineY, 0, baselineY - maxBarH);
          grad.addColorStop(0, 'rgba(16, 185, 129, 0.72)');
          grad.addColorStop(0.58, 'rgba(245, 158, 11, 0.84)');
          grad.addColorStop(1, 'rgba(239, 68, 68, 0.92)');

          ctx.fillStyle = playing ? grad : 'rgba(255, 255, 255, 0.08)';
          ctx.fillRect(x, y, barW, barH);

          // Peak cap dot
          if (playing) {
            const peakY = baselineY - Math.max(3, peakHold[i] * maxBarH) - 2;
            ctx.fillStyle = 'rgba(251, 191, 36, 0.85)';
            ctx.fillRect(x, peakY, barW, 2);
          }
        }
      }

      // 2. Oscilloscope Waveform Overlay
      if (mode === 'hybrid' || mode === 'waveform') {
        const midY = mode === 'waveform' ? height * 0.5 : height * 0.44;
        const amp = mode === 'waveform' ? height * 0.36 : height * 0.24;

        ctx.beginPath();
        for (let i = 0; i < wave.length; i += 1) {
          const x = (i / (wave.length - 1)) * width;
          const sample = playing ? wave[i] ?? 0 : 0;
          const y = midY - sample * amp;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }

        ctx.strokeStyle = playing ? 'rgba(56, 189, 248, 0.92)' : 'rgba(56, 189, 248, 0.24)';
        ctx.lineWidth = mode === 'waveform' ? 2 : 1.5;
        ctx.stroke();
      }

      // 3. Subtle beat flash indicator in top-left corner
      if (playing && (stepRef.current - 1) % 4 === 0) {
        ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
        ctx.fillRect(0, 0, width, 3);
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, []);

  return (
    <section className="rack-panel visualizer-stage" aria-label="Live Visualizer and Studio State">
      <div className="rack-header">
        <h2 className="rack-title">
          <Activity size={13} color="var(--amber)" />
          <span>Master Signal Analyzer</span>
        </h2>

        <div className="visualizer-mode-tabs" role="tablist" aria-label="Visualizer Display Mode">
          {(['hybrid', 'spectrum', 'waveform'] as VisualizerMode[]).map((mode) => (
            <button
              key={mode}
              id={`btn-viz-${mode}`}
              type="button"
              role="tab"
              aria-selected={vizMode === mode}
              className={`btn-tiny-tab ${vizMode === mode ? 'is-active' : ''}`}
              onClick={() => setVizMode(mode)}
            >
              {mode}
            </button>
          ))}
        </div>
      </div>

      <div className="visualizer-canvas-wrap">
        <canvas ref={canvasRef} className="visualizer-canvas" id="audio-visualizer-canvas" />
        <div className="quantize-rail" aria-hidden="true">
          <div
            className="quantize-rail-fill"
            style={{ width: `${telemetry.isPlaying ? (telemetry.step / 16) * 100 : 0}%` }}
          />
        </div>

        {telemetry.pendingActionsCount > 0 && telemetry.pendingForBar && (
          <div className="quantize-banner" id="quantize-pending-indicator" role="status">
            <Clock size={12} />
            <span>
              {telemetry.pendingActionsCount} change
              {telemetry.pendingActionsCount > 1 ? 's' : ''} queued for Bar{' '}
              {telemetry.pendingForBar}
            </span>
          </div>
        )}
      </div>

      {/* Current State Display */}
      <div className="state-strip" id="current-studio-state">
        <div className="progression-block">
          <span className="strip-label">Active Chord Progression (1 Bar / Chord)</span>
          <div className="chord-pills">
            {state.chords.map((chord, idx) => (
              <div
                key={`${chord}-${idx}`}
                className={`chord-slot ${
                  idx === telemetry.activeChordIndex ? 'is-current' : ''
                }`}
              >
                {chord}
              </div>
            ))}
          </div>
        </div>

        <div className="telemetry-grid">
          <div className="telemetry-item">
            <span className="strip-label">Drum Kit</span>
            <span className="telemetry-val">{state.drumKit}</span>
          </div>
          <div className="telemetry-item">
            <span className="strip-label">Harmony Voice</span>
            <span className="telemetry-val">{state.harmony.preset}</span>
          </div>
          <div className="telemetry-item">
            <span className="strip-label">Bass Vibe</span>
            <span className="telemetry-val">{state.bass.vibe}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
