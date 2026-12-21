import { useState, type FormEvent } from 'react';
import { Mic, MicOff, Music, Radio, Send, Sparkles } from 'lucide-react';

interface VoiceCommandBarProps {
  isBusy: boolean;
  isPttActive: boolean;
  isContinuous: boolean;
  isHumming: boolean;
  speechSupported: boolean;
  interimTranscript: string;
  voiceError: string | null;
  onStartPtt: () => void;
  onStopPtt: () => void;
  onToggleContinuous: () => void;
  onToggleHum: () => void;
  onSubmitText: (text: string) => void;
}

const EXAMPLE_COMMANDS = [
  'Switch to a disco groove at 120 BPM',
  'Change the progression to Dm7 - G7 - Cmaj7 - A7',
  'Swap the keys to an organ with a Leslie speaker and phaser',
  'Go live drums',
  'Make it melodic techno at 126 BPM with a warm pad',
  'Write an uplifting syncopated lead melody',
];

export function VoiceCommandBar({
  isBusy,
  isPttActive,
  isContinuous,
  isHumming,
  speechSupported,
  interimTranscript,
  voiceError,
  onStartPtt,
  onStopPtt,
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

  return (
    <section className="rack-panel" aria-label="Gemini Helium Voice and Command Console">
      <div className="rack-header">
        <h2 className="rack-title">
          <Sparkles size={13} color="var(--cyan)" />
          <span>Gemini Helium Live Command Console</span>
        </h2>
        <span
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: 10.5,
            color: 'var(--text-muted)',
          }}
        >
          HOLD SPACEBAR FOR PUSH-TO-TALK
        </span>
      </div>

      <div className="voice-console">
        <div className="voice-controls-row">
          <button
            id="btn-push-to-talk"
            type="button"
            className={`btn-ptt ${isPttActive ? 'is-recording' : ''}`}
            onPointerDown={(e) => {
              e.preventDefault();
              onStartPtt();
            }}
            onPointerUp={() => onStopPtt()}
            onPointerLeave={() => {
              if (isPttActive) onStopPtt();
            }}
            onPointerCancel={() => onStopPtt()}
            disabled={isHumming}
          >
            <Mic size={16} />
            <span>{isPttActive ? 'Listening... Release to Send' : 'Hold to Talk'}</span>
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
                ? 'Toggle hands-free continuous voice listening'
                : 'Browser SpeechRecognition unavailable — use Hold to Talk or text input'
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

          <div
            className={`voice-status-text ${
              voiceError ? 'is-error' : isPttActive || isContinuous || isHumming ? 'is-live' : ''
            }`}
            role="status"
          >
            {voiceError
              ? voiceError
              : isHumming
                ? 'Recording melody clip for Gemini Helium...'
                : interimTranscript
                  ? `"${interimTranscript}"`
                  : isContinuous
                    ? 'Mic armed — speak a command anytime'
                    : isBusy
                      ? 'Compiling actions with Gemini Helium...'
                      : 'Ready for voice or text'}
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
