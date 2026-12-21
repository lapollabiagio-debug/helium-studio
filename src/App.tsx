import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { studioAudioEngine } from './audio/StudioAudioEngine';
import { CommandStreamLog } from './components/CommandStreamLog';
import { StudioHeader } from './components/StudioHeader';
import { TrackMixer } from './components/TrackMixer';
import { VisualizerStage } from './components/VisualizerStage';
import { VoiceCommandBar } from './components/VoiceCommandBar';
import { useVocalRecorder } from './hooks/useVocalRecorder';
import { useVoiceCapture } from './hooks/useVoiceCapture';
import {
  StudioApiError,
  fetchHealth,
  generateVocalDrop,
  runOfflineDemoParser,
  sendGeminiCommand,
} from './services/commandClient';
import {
  INITIAL_STUDIO_STATE,
  type CommandLogEntry,
  type CustomTrackPattern,
  type GenerateVocalDropAction,
  type HealthStatus,
  type StudioAction,
  type StudioState,
  type TrackId,
  type TransportTelemetry,
  type VocalVoiceName,
} from './types/studio';

function formatNow(): string {
  return new Date().toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function makeId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function App() {
  const [studioState, setStudioState] = useState<StudioState>(() => studioAudioEngine.getState());
  const [telemetry, setTelemetry] = useState<TransportTelemetry>(() =>
    studioAudioEngine.getTelemetry(),
  );
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [demoMode, setDemoMode] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [ttsBusy, setTtsBusy] = useState(false);
  const [ttsError, setTtsError] = useState<string | null>(null);
  const [commandLog, setCommandLog] = useState<CommandLogEntry[]>([]);

  const checkHealth = useCallback(async () => {
    try {
      const h = await fetchHealth();
      setHealth(h);
    } catch {
      setHealth({
        ok: false,
        apiKeyConfigured: false,
        model: 'gemini-helium',
        message: 'Could not reach local Vite backend proxy at /api/health.',
      });
    }
  }, []);

  useEffect(() => {
    let active = true;
    studioAudioEngine.setCallbacks({
      onStateChange: (next) => setStudioState(next),
      onTelemetry: (next) => setTelemetry(next),
    });

    fetchHealth()
      .then((h) => {
        if (active) {
          setHealth(h);
          if (!h.apiKeyConfigured) {
            setDemoMode(true);
          }
        }
      })
      .catch(() => {
        if (active) {
          setHealth({
            ok: false,
            apiKeyConfigured: false,
            model: 'gemini-helium',
            message: 'Could not reach local Vite backend proxy at /api/health.',
          });
        }
      });

    return () => {
      active = false;
      studioAudioEngine.setCallbacks({});
    };
  }, []);

  const appendLog = useCallback((entry: CommandLogEntry) => {
    setCommandLog((prev) => [entry, ...prev].slice(0, 50));
  }, []);

  const updateLog = useCallback((id: string, patch: Partial<CommandLogEntry>) => {
    setCommandLog((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, []);

  const synthesizeAndAddVocalDrop = useCallback(
    async (params: GenerateVocalDropAction['params'], logId?: string) => {
      const id = logId ?? makeId();
      if (!logId) {
        appendLog({
          id,
          timestamp: formatNow(),
          input: `[AI Vocal Drop] "${params.text}" (${params.voice ?? 'Kore'})`,
          inputMode: 'text',
          status: 'pending_api',
          actions: [{ type: 'vocals.generate_drop', params }],
        });
      }

      setTtsBusy(true);
      setTtsError(null);
      try {
        const res = await generateVocalDrop({
          text: params.text,
          style: params.style,
          voice: params.voice,
        });
        const bars: 2 | 4 = params.bars === 2 ? 2 : 4;
        const track = await studioAudioEngine.addVocalTrackFromBase64(res.audioBase64, {
          name: params.name || `AI Vocal (${res.voice})`,
          source: 'tts',
          bars,
          phrase: params.text,
          voice: res.voice,
          pitchSemitones: params.pitchSemitones ?? 0,
        });
        updateLog(id, {
          status: 'applied',
          appliedBar: studioAudioEngine.getTelemetry().bar,
          model: res.model,
          latencyMs: res.latencyMs,
          summary: `Synthesized "${params.text}" (${res.voice}, ${track.bars}-bar loop).`,
          source: 'gemini-helium',
        });
      } catch (err) {
        const code = err instanceof StudioApiError ? err.code : 'TTS_ERROR';
        const message =
          err instanceof Error ? err.message : 'Failed to synthesize AI vocal drop.';
        setTtsError(message);
        updateLog(id, {
          status: 'error',
          errorCode: code,
          errorMessage: message,
        });
      } finally {
        setTtsBusy(false);
      }
    },
    [appendLog, updateLog],
  );

  const dispatchStudioActions = useCallback(
    (
      id: string,
      actions: StudioAction[],
      meta: {
        input?: string;
        model: string;
        latencyMs: number;
        summary: string;
        source: 'gemini-helium' | 'offline-demo';
      },
    ) => {
      const ttsActions = actions.filter(
        (a): a is GenerateVocalDropAction => a.type === 'vocals.generate_drop',
      );
      const synthActions = actions.filter((a) => a.type !== 'vocals.generate_drop');

      if (synthActions.length > 0) {
        const { quantized, targetBar } = studioAudioEngine.queueActions(
          synthActions,
          (appliedBar) => {
            if (ttsActions.length === 0) {
              updateLog(id, { status: 'applied', appliedBar });
            }
          },
        );
        updateLog(id, {
          ...(meta.input ? { input: meta.input } : {}),
          status: ttsActions.length > 0 ? 'pending_api' : quantized ? 'queued' : 'applied',
          targetBar,
          appliedBar: quantized || ttsActions.length > 0 ? undefined : targetBar,
          model: meta.model,
          latencyMs: meta.latencyMs,
          summary: meta.summary,
          actions,
          source: meta.source,
        });
      } else {
        updateLog(id, {
          ...(meta.input ? { input: meta.input } : {}),
          status: ttsActions.length > 0 ? 'pending_api' : 'applied',
          model: meta.model,
          latencyMs: meta.latencyMs,
          summary: meta.summary,
          actions,
          source: meta.source,
        });
      }

      if (ttsActions.length > 0) {
        void (async () => {
          for (const act of ttsActions) {
            await synthesizeAndAddVocalDrop(act.params, id);
          }
        })();
      }
    },
    [synthesizeAndAddVocalDrop, updateLog],
  );

  const executeTextOrVoiceCommand = useCallback(
    async (transcript: string, inputMode: 'voice' | 'text') => {
      const id = makeId();
      appendLog({
        id,
        timestamp: formatNow(),
        input: transcript,
        inputMode,
        status: 'pending_api',
      });

      setIsBusy(true);
      try {
        const response = demoMode
          ? runOfflineDemoParser(transcript, studioAudioEngine.getState())
          : await sendGeminiCommand({
              transcript,
              mode: 'command',
              currentState: studioAudioEngine.getState(),
            });

        dispatchStudioActions(id, response.actions, {
          model: response.model,
          latencyMs: response.latencyMs,
          summary: response.summary,
          source: response.source,
        });
      } catch (err) {
        if (err instanceof StudioApiError) {
          updateLog(id, {
            status: 'error',
            errorCode: err.code,
            errorMessage: err.message,
          });
        } else {
          updateLog(id, {
            status: 'error',
            errorCode: 'NETWORK_ERROR',
            errorMessage: err instanceof Error ? err.message : 'Unexpected error dispatching command.',
          });
        }
      } finally {
        setIsBusy(false);
      }
    },
    [appendLog, demoMode, dispatchStudioActions, updateLog],
  );

  const executeAudioClip = useCallback(
    async (audioBase64: string, mimeType: string, mode: 'command' | 'hum') => {
      const id = makeId();
      appendLog({
        id,
        timestamp: formatNow(),
        input: mode === 'hum' ? '[Hummed / Sung Melody Audio Clip]' : '[Spoken Voice Audio Clip]',
        inputMode: mode === 'hum' ? 'hum' : 'voice',
        status: 'pending_api',
      });

      if (demoMode) {
        updateLog(id, {
          status: 'error',
          errorCode: 'LIVE_HELIUM_REQUIRED',
          errorMessage:
            'Multimodal audio transcription requires Live Gemini Helium. Switch off Demo Parser and configure GEMINI_API_KEY in .env.',
        });
        return;
      }

      setIsBusy(true);
      try {
        const response = await sendGeminiCommand({
          audioBase64,
          audioMimeType: mimeType,
          mode,
          currentState: studioAudioEngine.getState(),
        });

        const displayInput =
          response.transcript ||
          (mode === 'hum' ? 'Transcribed hummed melody' : 'Transcribed voice command');

        dispatchStudioActions(id, response.actions, {
          input: displayInput,
          model: response.model,
          latencyMs: response.latencyMs,
          summary: response.summary,
          source: response.source,
        });
      } catch (err) {
        if (err instanceof StudioApiError) {
          updateLog(id, {
            status: 'error',
            errorCode: err.code,
            errorMessage: err.message,
          });
        } else {
          updateLog(id, {
            status: 'error',
            errorCode: 'AUDIO_ERROR',
            errorMessage: err instanceof Error ? err.message : 'Failed to send audio clip.',
          });
        }
      } finally {
        setIsBusy(false);
      }
    },
    [appendLog, demoMode, dispatchStudioActions, updateLog],
  );

  const voice = useVoiceCapture({
    preferDirectAudio: !demoMode,
    onTranscriptCommand: (transcript) => {
      void executeTextOrVoiceCommand(transcript, 'voice');
    },
    onAudioClip: (base64, mime, mode) => {
      void executeAudioClip(base64, mime, mode);
    },
    onMicActiveChange: (active) => {
      studioAudioEngine.setVoiceDucking(active);
    },
  });

  const vocalRecorder = useVocalRecorder({
    bpm: studioState.bpm,
    selectedDeviceId: voice.selectedDeviceId,
    onVocalRecorded: async (audioBuffer, bars) => {
      const count = studioAudioEngine.getState().vocalTracks.filter((v) => v.source === 'recorded').length + 1;
      const track = await studioAudioEngine.addVocalTrackFromAudioBuffer(audioBuffer, {
        name: `Live Vocal ${count}`,
        source: 'recorded',
        bars,
      });
      appendLog({
        id: makeId(),
        timestamp: formatNow(),
        input: `[Live Vocal Recorder] Recorded ${bars}-bar vocal loop`,
        inputMode: 'voice',
        status: 'applied',
        appliedBar: studioAudioEngine.getTelemetry().bar,
        model: 'web-audio-looper',
        latencyMs: 0,
        summary: `Mounted "${track.name}" (${track.durationSec}s) with Vocal EQ, Compressor, Pitch Shift, Delay & Reverb.`,
      });
    },
  });

  // Spacebar Push-to-Talk shortcut when user isn't typing in a text field
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      void voice.startSpacePtt();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      voice.stopSpacePtt();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [voice]);

  const handlePlay = useCallback(async () => {
    await studioAudioEngine.play();
  }, []);

  const handleStop = useCallback(() => {
    studioAudioEngine.stop();
  }, []);

  const handleQuickAction = useCallback(
    (action: StudioAction, label: string) => {
      const id = makeId();
      const { quantized, targetBar } = studioAudioEngine.queueActions([action], (appliedBar) => {
        updateLog(id, { status: 'applied', appliedBar });
      });

      appendLog({
        id,
        timestamp: formatNow(),
        input: `[Studio Control] ${label}`,
        inputMode: 'text',
        status: quantized ? 'queued' : 'applied',
        targetBar,
        appliedBar: quantized ? undefined : targetBar,
        model: 'direct-control',
        latencyMs: 0,
        summary: quantized
          ? `Queued for bar ${targetBar} downbeat.`
          : 'Applied immediately (transport stopped).',
        actions: [action],
      });
    },
    [appendLog, updateLog],
  );

  const handleBpmStep = useCallback(
    (delta: number) => {
      const nextBpm = Math.max(60, Math.min(180, studioState.bpm + delta));
      handleQuickAction({ type: 'compose.set_bpm', params: { bpm: nextBpm } }, `BPM -> ${nextBpm}`);
    },
    [handleQuickAction, studioState.bpm],
  );

  const handleTrackMute = useCallback((track: TrackId, muted: boolean) => {
    studioAudioEngine.setTrackMute(track, muted);
  }, []);

  const handleTrackSolo = useCallback((track: TrackId, solo: boolean) => {
    studioAudioEngine.setTrackSolo(track, solo);
  }, []);

  const handleTrackVolume = useCallback((track: TrackId, volumeDb: number) => {
    studioAudioEngine.setTrackVolume(track, volumeDb);
  }, []);

  const handleCustomTrackMute = useCallback((id: string, muted: boolean) => {
    studioAudioEngine.setCustomTrackMute(id, muted);
  }, []);

  const handleCustomTrackSolo = useCallback((id: string, solo: boolean) => {
    studioAudioEngine.setCustomTrackSolo(id, solo);
  }, []);

  const handleCustomTrackVolume = useCallback((id: string, volumeDb: number) => {
    studioAudioEngine.setCustomTrackVolume(id, volumeDb);
  }, []);

  const handleCustomTrackPattern = useCallback((id: string, pattern: CustomTrackPattern) => {
    studioAudioEngine.setCustomTrackPattern(id, pattern);
  }, []);

  const handleVocalTrackMute = useCallback((id: string, muted: boolean) => {
    studioAudioEngine.setVocalTrackMute(id, muted);
  }, []);

  const handleVocalTrackSolo = useCallback((id: string, solo: boolean) => {
    studioAudioEngine.setVocalTrackSolo(id, solo);
  }, []);

  const handleVocalTrackVolume = useCallback((id: string, volumeDb: number) => {
    studioAudioEngine.setVocalTrackVolume(id, volumeDb);
  }, []);

  const handleVocalTrackPitch = useCallback((id: string, semitones: number) => {
    studioAudioEngine.setVocalTrackPitch(id, semitones);
  }, []);

  const handleVocalTrackFxWet = useCallback((id: string, wet: boolean) => {
    studioAudioEngine.setVocalTrackFxWet(id, wet);
  }, []);

  const handleVocalTrackRemove = useCallback((id: string) => {
    studioAudioEngine.removeVocalTrack(id);
  }, []);

  const handleGenerateAiVocal = useCallback(
    (phrase: string, voiceName: VocalVoiceName, bars: 2 | 4) => {
      vocalRecorder.clearError();
      void synthesizeAndAddVocalDrop({
        text: phrase,
        voice: voiceName,
        bars,
        name: `AI Vocal (${voiceName})`,
        style: 'soulful, warm, rhythmic deep house studio vocalist',
      });
    },
    [synthesizeAndAddVocalDrop, vocalRecorder],
  );

  const handleBassFilter = useCallback((cutoffHz: number, resonance: number) => {
    studioAudioEngine.setBassFilter(cutoffHz, resonance);
  }, []);

  const handleMasterVolume = useCallback((db: number) => {
    studioAudioEngine.setMasterVolume(db);
  }, []);

  const handleLeadActive = useCallback((active: boolean) => {
    studioAudioEngine.setLeadActive(active);
  }, []);

  const showMissingKeyBanner = Boolean(health && !health.apiKeyConfigured && !demoMode);

  return (
    <div className="studio-shell">
      <StudioHeader
        state={studioState || INITIAL_STUDIO_STATE}
        telemetry={telemetry}
        health={health}
        demoMode={demoMode}
        onPlay={() => void handlePlay()}
        onStop={handleStop}
        onBpmStep={handleBpmStep}
        onMasterVolumeChange={handleMasterVolume}
        onToggleDemoMode={() => setDemoMode((v) => !v)}
      />

      {showMissingKeyBanner && (
        <div className="api-alert-banner" id="missing-api-key-banner" role="alert">
          <div className="api-alert-content">
            <AlertTriangle size={16} color="var(--amber)" style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>GEMINI_API_KEY not found on local proxy.</strong> Copy{' '}
              <code>.env.example</code> to <code>.env</code>, set <code>GEMINI_API_KEY</code>, and
              refresh — or toggle <strong>DEMO PARSER</strong> to test quantized commands offline.
            </div>
          </div>
          <div className="api-alert-actions">
            <button
              id="btn-enable-demo-banner"
              type="button"
              className="btn-mode-toggle is-active"
              onClick={() => setDemoMode(true)}
            >
              Enable Demo Parser
            </button>
            <button
              id="btn-recheck-health"
              type="button"
              className="btn-mode-toggle"
              onClick={() => void checkHealth()}
            >
              <RefreshCw size={12} />
              <span>Recheck .env</span>
            </button>
          </div>
        </div>
      )}

      <main className="studio-workspace">
        <div className="studio-main-col">
          <VisualizerStage state={studioState} telemetry={telemetry} />

          <TrackMixer
            state={studioState}
            telemetry={telemetry}
            vocalRecPhase={vocalRecorder.phase}
            vocalRecCountIn={vocalRecorder.countInBeat}
            vocalRecProgress={vocalRecorder.recordingProgress}
            vocalRecError={vocalRecorder.error}
            ttsBusy={ttsBusy}
            ttsError={ttsError}
            onStartVocalLoop={(bars) => {
              setTtsError(null);
              void vocalRecorder.startVocalLoop(bars);
            }}
            onCancelVocalLoop={vocalRecorder.cancelRecording}
            onGenerateAiVocal={handleGenerateAiVocal}
            onTrackMute={handleTrackMute}
            onTrackSolo={handleTrackSolo}
            onTrackVolume={handleTrackVolume}
            onCustomTrackMute={handleCustomTrackMute}
            onCustomTrackSolo={handleCustomTrackSolo}
            onCustomTrackVolume={handleCustomTrackVolume}
            onCustomTrackPattern={handleCustomTrackPattern}
            onVocalTrackMute={handleVocalTrackMute}
            onVocalTrackSolo={handleVocalTrackSolo}
            onVocalTrackVolume={handleVocalTrackVolume}
            onVocalTrackPitch={handleVocalTrackPitch}
            onVocalTrackFxWet={handleVocalTrackFxWet}
            onVocalTrackRemove={handleVocalTrackRemove}
            onBassFilter={handleBassFilter}
            onLeadActiveChange={handleLeadActive}
            onQuickAction={handleQuickAction}
          />

          <VoiceCommandBar
            isBusy={isBusy}
            isPttActive={voice.isPttActive}
            isContinuous={voice.isContinuous}
            isHumming={voice.isHumming}
            speechSupported={voice.speechSupported}
            directAudioMode={!demoMode}
            interimTranscript={voice.interimTranscript}
            voiceError={voice.voiceError}
            micLevel={voice.micLevel}
            micStatusNote={voice.micStatusNote}
            activeDeviceLabel={voice.activeDeviceLabel}
            inputDevices={voice.inputDevices}
            selectedDeviceId={voice.selectedDeviceId}
            onSelectDevice={voice.setSelectedDeviceId}
            onToggleTalk={() => void voice.toggleTalk()}
            onToggleContinuous={() => void voice.toggleContinuous()}
            onToggleHum={() => void voice.toggleHumCapture()}
            onSubmitText={(txt) => void executeTextOrVoiceCommand(txt, 'text')}
          />
        </div>

        <div className="studio-side-col">
          <CommandStreamLog entries={commandLog} onClear={() => setCommandLog([])} />
        </div>
      </main>
    </div>
  );
}

export default App;
