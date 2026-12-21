import { useCallback, useEffect, useRef, useState } from 'react';

interface SpeechRecognitionResultItem {
  transcript: string;
}

interface SpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionResultItem;
}

interface SpeechRecognitionEvent extends Event {
  readonly resultIndex: number;
  readonly results: ArrayLike<SpeechRecognitionResult>;
}

interface SpeechRecognitionErrorEvent extends Event {
  readonly error: string;
}

interface BrowserSpeechRecognition extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEvent) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => BrowserSpeechRecognition;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read audio recording'));
    reader.readAsDataURL(blob);
  });
}

export interface UseVoiceCaptureOptions {
  onTranscriptCommand: (transcript: string) => void;
  onAudioClip: (audioBase64: string, mimeType: string, mode: 'command' | 'hum') => void;
}

export function useVoiceCapture({
  onTranscriptCommand,
  onAudioClip,
}: UseVoiceCaptureOptions) {
  const [speechSupported] = useState<boolean>(() => Boolean(getSpeechRecognitionCtor()));
  const [isPttActive, setIsPttActive] = useState(false);
  const [isContinuous, setIsContinuous] = useState(false);
  const [isHumming, setIsHumming] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const continuousRef = useRef(false);
  const pttRef = useRef(false);
  const pendingPttTranscriptRef = useRef('');

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const activeRecordingModeRef = useRef<'command' | 'hum' | null>(null);

  const onTranscriptRef = useRef(onTranscriptCommand);
  const onAudioClipRef = useRef(onAudioClip);

  useEffect(() => {
    onTranscriptRef.current = onTranscriptCommand;
    onAudioClipRef.current = onAudioClip;
  }, [onTranscriptCommand, onAudioClip]);

  const stopMediaStream = useCallback(() => {
    mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    mediaStreamRef.current = null;
  }, []);

  const startAudioRecording = useCallback(
    async (mode: 'command' | 'hum') => {
      setVoiceError(null);
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setVoiceError('Microphone capture is unavailable in this browser context.');
        return false;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaStreamRef.current = stream;
        audioChunksRef.current = [];
        activeRecordingModeRef.current = mode;

        const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : MediaRecorder.isTypeSupported('audio/webm')
            ? 'audio/webm'
            : '';

        const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
        mediaRecorderRef.current = recorder;

        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) {
            audioChunksRef.current.push(ev.data);
          }
        };

        recorder.onstop = async () => {
          const recMode = activeRecordingModeRef.current ?? 'hum';
          activeRecordingModeRef.current = null;
          stopMediaStream();

          const chunks = audioChunksRef.current;
          audioChunksRef.current = [];
          if (chunks.length === 0) return;

          const finalMime = recorder.mimeType || 'audio/webm';
          const blob = new Blob(chunks, { type: finalMime });
          if (blob.size < 800) {
            setVoiceError('Recording was too short. Hold a bit longer and try again.');
            return;
          }

          try {
            const base64 = await blobToBase64(blob);
            onAudioClipRef.current(base64, finalMime.split(';')[0], recMode);
          } catch {
            setVoiceError('Could not encode audio recording.');
          }
        };

        recorder.start();
        return true;
      } catch (err) {
        stopMediaStream();
        const msg = err instanceof Error ? err.message : 'Microphone permission denied.';
        setVoiceError(`Mic unavailable: ${msg}`);
        return false;
      }
    },
    [stopMediaStream],
  );

  const stopAudioRecording = useCallback(() => {
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    }
    mediaRecorderRef.current = null;
  }, []);

  const stopSpeechRecognition = useCallback(() => {
    const rec = recognitionRef.current;
    if (rec) {
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        // Ignore already-stopped recognition
      }
      recognitionRef.current = null;
    }
  }, []);

  const startSpeechRecognition = useCallback(
    (continuousMode: boolean) => {
      const Ctor = getSpeechRecognitionCtor();
      if (!Ctor) return false;

      stopSpeechRecognition();
      setVoiceError(null);
      pendingPttTranscriptRef.current = '';

      const recognition = new Ctor();
      recognition.continuous = continuousMode;
      recognition.interimResults = true;
      recognition.lang = 'en-US';

      recognition.onresult = (event) => {
        let interim = '';
        let finalSegment = '';

        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const res = event.results[i];
          const text = res[0]?.transcript ?? '';
          if (res.isFinal) {
            finalSegment += `${text} `;
          } else {
            interim += text;
          }
        }

        if (continuousMode) {
          setInterimTranscript(interim.trim());
          const trimmed = finalSegment.trim();
          if (trimmed.length > 0) {
            setInterimTranscript('');
            onTranscriptRef.current(trimmed);
          }
        } else {
          if (finalSegment.trim()) {
            pendingPttTranscriptRef.current = `${pendingPttTranscriptRef.current} ${finalSegment.trim()}`.trim();
          }
          setInterimTranscript(`${pendingPttTranscriptRef.current} ${interim}`.trim());
        }
      };

      recognition.onerror = (event) => {
        if (event.error === 'no-speech' || event.error === 'aborted') {
          return;
        }
        setVoiceError(`Voice recognition error: ${event.error}`);
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          continuousRef.current = false;
          setIsContinuous(false);
          pttRef.current = false;
          setIsPttActive(false);
        }
      };

      recognition.onend = () => {
        if (continuousRef.current) {
          // Auto-restart continuous listening seamlessly
          try {
            recognition.start();
          } catch {
            continuousRef.current = false;
            setIsContinuous(false);
          }
          return;
        }

        if (!pttRef.current && pendingPttTranscriptRef.current) {
          const finalCmd = pendingPttTranscriptRef.current.trim();
          pendingPttTranscriptRef.current = '';
          setInterimTranscript('');
          if (finalCmd) {
            onTranscriptRef.current(finalCmd);
          }
        }
      };

      recognitionRef.current = recognition;
      try {
        recognition.start();
        return true;
      } catch {
        setVoiceError('Unable to start browser speech recognition.');
        return false;
      }
    },
    [stopSpeechRecognition],
  );

  // Push-to-Talk: press & hold (uses SpeechRecognition if available, else MediaRecorder -> Gemini Helium audio)
  const startPushToTalk = useCallback(async () => {
    if (pttRef.current || isHumming) return;
    if (continuousRef.current) {
      continuousRef.current = false;
      setIsContinuous(false);
      stopSpeechRecognition();
    }

    pttRef.current = true;
    setIsPttActive(true);
    setInterimTranscript('');

    if (speechSupported) {
      const started = startSpeechRecognition(false);
      if (!started) {
        pttRef.current = false;
        setIsPttActive(false);
      }
    } else {
      const started = await startAudioRecording('command');
      if (!started) {
        pttRef.current = false;
        setIsPttActive(false);
      }
    }
  }, [isHumming, speechSupported, startAudioRecording, startSpeechRecognition, stopSpeechRecognition]);

  const stopPushToTalk = useCallback(() => {
    if (!pttRef.current) return;
    pttRef.current = false;
    setIsPttActive(false);

    if (speechSupported) {
      const rec = recognitionRef.current;
      if (rec) {
        try {
          rec.stop();
        } catch {
          // Ignore
        }
      }
      // Also flush interim transcript if browser didn't emit isFinal before release
      setTimeout(() => {
        setInterimTranscript((current) => {
          const fallback = (pendingPttTranscriptRef.current || current).trim();
          pendingPttTranscriptRef.current = '';
          if (fallback) {
            onTranscriptRef.current(fallback);
          }
          return '';
        });
      }, 260);
    } else {
      stopAudioRecording();
    }
  }, [speechSupported, stopAudioRecording]);

  // Continuous Listening toggle
  const toggleContinuous = useCallback(() => {
    if (!speechSupported) {
      setVoiceError(
        'Continuous SpeechRecognition requires Chrome/Edge. Use Push-to-Talk (audio upload) or text input here.',
      );
      return;
    }

    if (continuousRef.current) {
      continuousRef.current = false;
      setIsContinuous(false);
      setInterimTranscript('');
      stopSpeechRecognition();
    } else {
      if (isHumming) {
        setIsHumming(false);
        stopAudioRecording();
      }
      continuousRef.current = true;
      setIsContinuous(true);
      const started = startSpeechRecognition(true);
      if (!started) {
        continuousRef.current = false;
        setIsContinuous(false);
      }
    }
  }, [isHumming, speechSupported, startSpeechRecognition, stopAudioRecording, stopSpeechRecognition]);

  // Hum / Sing Melody capture (records audio clip -> Gemini Helium transcribe_melody)
  const toggleHumCapture = useCallback(async () => {
    if (isHumming) {
      setIsHumming(false);
      stopAudioRecording();
      return;
    }

    if (continuousRef.current) {
      continuousRef.current = false;
      setIsContinuous(false);
      stopSpeechRecognition();
    }

    const started = await startAudioRecording('hum');
    if (started) {
      setIsHumming(true);
    }
  }, [isHumming, startAudioRecording, stopAudioRecording, stopSpeechRecognition]);

  useEffect(() => {
    return () => {
      continuousRef.current = false;
      stopSpeechRecognition();
      stopAudioRecording();
      stopMediaStream();
    };
  }, [stopAudioRecording, stopMediaStream, stopSpeechRecognition]);

  return {
    speechSupported,
    isPttActive,
    isContinuous,
    isHumming,
    interimTranscript,
    voiceError,
    clearVoiceError: () => setVoiceError(null),
    startPushToTalk,
    stopPushToTalk,
    toggleContinuous,
    toggleHumCapture,
  };
}
