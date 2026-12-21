import { useState, type FormEvent } from 'react';
import { Mic, MicOff, Music, Radio, Send, Sparkles } from 'lucide-react';
import type { AudioInputDevice } from '../hooks/useVoiceCapture';

interface VoiceCommandBarProps {
  isBusy: boolean;
  isPttActive: boolean;
  isContinuous: boolean;
  isHumming: boolean;
  speechSupported: boolean;
  directAudioMode: boolean;
  interimTranscript: string;
  voiceError: string | null;
  micLevel: number;
  micStatusNote: string;
  activeDeviceLabel: string;
  inputDevices: AudioInputDevice[];
  selectedDeviceId: string;
  onSelectDevice: (deviceId: string) => void;
  onToggleTalk: () => void;
  onToggleContinuous: () => void;
  onToggleHum: () => void;
  onSubmitText: (text: string) => void;
}

const EXAMPLE_COMMANDS = [
  'Switch to a disco groove at 120 BPM',
  'Add a vocal choir',
  'Add an AI vocal saying feel the rhythm in your soul',
  'Add a funky guitar track',
  'Add an arpeggiator',
  'Change the progression to Dm7 - G7 - Cmaj7 - A7',
  'Swap the keys to an organ with a Leslie speaker and phaser',
  'Go live drums',
];

export function VoiceCommandBar({
  isBusy,
  isPttActive,
  isContinuous,
  isHumming,
  speechSupported,
  directAudioMode,
  interimTranscript,
  voiceError,
  micLevel,
  micStatusNote,
  activeDeviceLabel,
  inputDevices,
  selectedDeviceId,
  onSelectDevice,
  onToggleTalk,
  onToggleContinuous,
  onToggleHum,
  onSubmitText,
}: VoiceCommandBarProps) {
  const [text, setText] = useState('');

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || isBusy) return;
    onSubmitText(trimmed);
    setText('');
  };

  const micActive = isPttActive || isContinuous || isHumming;
  const showMicMeter = isHumming || ((isPttActive || isContinuous) && directAudioMode);
  const micPct = Math.round(micLevel * 100);

  return (
    <section className="rack-panel" aria-label="Gemini Helium Voice and Command Console">
      <div className="rack-header">
        <h2 className="rack-title">
          <Sparkles size={13} color="var(--cyan)" />
          <span>Gemini Helium Live Command Console</span>
        </h2>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {inputDevices.length > 0 && (
            <select
              id="select-mic-device"
              aria-label="Microphone Input Device"
              className="studio-select"
              style={{ width: 200, height: 24, fontSize: 10.5 }}
              value={selectedDeviceId}
              onChange={(e) => onSelectDevice(e.target.value)}
            >
              <option value="">Default System Mic</option>
              {inputDevices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label}
                </option>
              ))}
            </select>
          )}
          <span
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 10.5,
              color: 'var(--text-muted)',
              whiteSpace: 'nowrap',
            }}
          >
            {directAudioMode ? 'DIRECT HELIUM AUDIO' : 'CHROME SPEECH'}
          </span>
        </div>
      </div>

      <div className="voice-console">
        <div className="voice-controls-row">
          <button
            id="btn-push-to-talk"
            type="button"
            className={`btn-ptt ${isPttActive ? 'is-recording' : ''}`}
            onClick={onToggleTalk}
            disabled={isHumming}
            title="Click to start talking, then click again to send (or hold SPACEBAR)"
          >
            <Mic size={16} />
            <span>{isPttActive ? 'Stop & Send' : 'Start Talking'}</span>
            <span className="kbd-hint">SPACE</span>
          </button>

          <button
            id="btn-continuous-listen"
            type="button"
            className={`btn-listen ${isContinuous ? 'is-listening' : ''}`}
            onClick={onToggleContinuous}
            aria-pressed={isContinuous}
            title={
              speechSupported
                ? 'Toggle hands-free continuous voice listening (Chrome / Edge)'
                : 'Continuous SpeechRecognition requires Chrome/Edge — use Start Talking'
            }
          >
            {isContinuous ? <Radio size={15} /> : <MicOff size={15} />}
            <span>{isContinuous ? 'Continuous: ON' : 'Continuous Listening'}</span>
          </button>

          <button
            id="btn-hum-melody"
            type="button"
            className={`btn-hum ${isHumming ? 'is-humming' : ''}`}
            onClick={onToggleHum}
            aria-pressed={isHumming}
            title="Record a short hummed or sung melody for Gemini Helium to transcribe to the Lead track"
          >
            <Music size={15} />
            <span>{isHumming ? 'Stop & Transcribe Hum' : 'Hum Melody'}</span>
          </button>

          {showMicMeter && (
            <div
              className="mic-meter-pill"
              title={activeDeviceLabel ? `Active mic: ${activeDeviceLabel}` : 'Live microphone input level'}
              aria-label="Live microphone input level"
            >
              <span className="mic-meter-label">MIC {micPct}%</span>
              <div className="mic-meter-bar">
                <div
                  className="mic-meter-fill"
                  style={{ width: `${Math.max(4, micPct)}%` }}
                />
              </div>
            </div>
          )}

          <div
            className={`voice-status-text ${
              voiceError ? 'is-error' : micActive ? 'is-live' : ''
            }`}
            role="status"
          >
            {voiceError
              ? voiceError
              : interimTranscript
                ? `"${interimTranscript}"`
                : micStatusNote
                  ? activeDeviceLabel
                    ? `${micStatusNote} (${activeDeviceLabel})`
                    : micStatusNote
                  : isBusy
                    ? 'Compiling actions with Gemini Helium...'
                    : 'Click Start Talking (or hold SPACE) to speak a command'}
          </div>
        </div>

        <form className="command-form" onSubmit={handleSubmit}>
          <input
            id="input-text-command"
            type="text"
            className="command-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder='Type a studio command... e.g. "Switch to a disco groove at 120 BPM"'
            autoComplete="off"
          />
          <button
            id="btn-send-command"
            type="submit"
            className="btn-send"
            disabled={isBusy || !text.trim()}
          >
            <Send size={14} />
            <span>{isBusy ? 'SENDING...' : 'SEND'}</span>
          </button>
        </form>

        <div className="quick-prompts" aria-label="Quick Test Commands">
          {EXAMPLE_COMMANDS.map((cmd, idx) => (
            <button
              key={cmd}
              id={`btn-quick-prompt-${idx}`}
              type="button"
              className="btn-prompt-chip"
              disabled={isBusy}
              onClick={() => onSubmitText(cmd)}
            >
              {cmd}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
