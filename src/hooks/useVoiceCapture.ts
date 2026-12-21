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
  onaudiostart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onresult: ((ev: SpeechRecognitionEvent) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => BrowserSpeechRecognition;

export interface AudioInputDevice {
  deviceId: string;
  label: string;
}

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

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return '';
}

export interface UseVoiceCaptureOptions {
  /** When true (Live Gemini Helium active), Push-to-Talk records direct mic audio for Gemini Helium (works on Safari, Arc, Brave, Chrome, Firefox) */
  preferDirectAudio: boolean;
  onTranscriptCommand: (transcript: string) => void;
  onAudioClip: (audioBase64: string, mimeType: string, mode: 'command' | 'hum') => void;
}

export function useVoiceCapture({
  preferDirectAudio,
  onTranscriptCommand,
  onAudioClip,
}: UseVoiceCaptureOptions) {
  const [speechSupported] = useState<boolean>(() => Boolean(getSpeechRecognitionCtor()));
  const [isPttActive, setIsPttActive] = useState(false);
  const [isContinuous, setIsContinuous] = useState(false);
  const [isHumming, setIsHumming] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [micStatusNote, setMicStatusNote] = useState('');
  const [inputDevices, setInputDevices] = useState<AudioInputDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const continuousRef = useRef(false);
  const pttRef = useRef(false);
  const pttStartedAtRef = useRef(0);
  const pttUsingAudioRef = useRef(false);
  const pendingPttTranscriptRef = useRef('');
  const latestInterimRef = useRef('');

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const activeRecordingModeRef = useRef<'command' | 'hum' | null>(null);

  // Live microphone level meter nodes
  const meterCtxRef = useRef<AudioContext | null>(null);
  const meterRafRef = useRef<number>(0);

  const onTranscriptRef = useRef(onTranscriptCommand);
  const onAudioClipRef = useRef(onAudioClip);
  const preferDirectAudioRef = useRef(preferDirectAudio);
  const selectedDeviceIdRef = useRef(selectedDeviceId);

  useEffect(() => {
    onTranscriptRef.current = onTranscriptCommand;
    onAudioClipRef.current = onAudioClip;
    preferDirectAudioRef.current = preferDirectAudio;
    selectedDeviceIdRef.current = selectedDeviceId;
  }, [onTranscriptCommand, onAudioClip, preferDirectAudio, selectedDeviceId]);

  const refreshDevices = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Microphone ${idx + 1}`,
        }));
      setInputDevices(inputs);
    } catch {
      // Ignore enumeration errors before permission grant
    }
  }, []);

  useEffect(() => {
    let active = true;
    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.enumerateDevices) {
      navigator.mediaDevices
        .enumerateDevices()
        .then((devices) => {
          if (!active) return;
          setInputDevices(
            devices
              .filter((d) => d.kind === 'audioinput')
              .map((d, idx) => ({
                deviceId: d.deviceId,
                label: d.label || `Microphone ${idx + 1}`,
              })),
          );
        })
        .catch(() => {});
    }
    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.addEventListener) {
      const handler = () => void refreshDevices();
      navigator.mediaDevices.addEventListener('devicechange', handler);
      return () => {
        active = false;
        navigator.mediaDevices.removeEventListener('devicechange', handler);
      };
    }
    return () => {
      active = false;
    };
  }, [refreshDevices]);

  const stopMicMeter = useCallback(() => {
    if (meterRafRef.current) {
      cancelAnimationFrame(meterRafRef.current);
      meterRafRef.current = 0;
    }
    if (meterCtxRef.current) {
      void meterCtxRef.current.close().catch(() => {});
      meterCtxRef.current = null;
    }
    setMicLevel(0);
  }, []);

  const startMicMeter = useCallback(
    (stream: MediaStream) => {
      stopMicMeter();
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        meterCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const buf = new Uint8Array(analyser.fftSize);

        const tick = () => {
          analyser.getByteTimeDomainData(buf);
          let sumSq = 0;
          for (let i = 0; i < buf.length; i += 1) {
            const v = (buf[i] - 128) / 128;
            sumSq += v * v;
          }
          const rms = Math.sqrt(sumSq / buf.length);
          setMicLevel(Math.min(1, rms * 4.5));
          meterRafRef.current = requestAnimationFrame(tick);
        };
        meterRafRef.current = requestAnimationFrame(tick);
      } catch {
        // Non-fatal if meter context fails
      }
    },
    [stopMicMeter],
  );

  const stopMediaStream = useCallback(() => {
    stopMicMeter();
    mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    mediaStreamRef.current = null;
  }, [stopMicMeter]);

  const startAudioRecording = useCallback(
    async (mode: 'command' | 'hum') => {
      setVoiceError(null);
      setMicStatusNote('');
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setVoiceError('Microphone capture is unavailable in this browser context.');
        return false;
      }

      try {
        const audioConstraints: MediaTrackConstraints = {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(selectedDeviceIdRef.current ? { deviceId: { exact: selectedDeviceIdRef.current } } : {}),
        };
        const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
        // Refresh device labels now that permission has been granted
        void refreshDevices();

        mediaStreamRef.current = stream;
        audioChunksRef.current = [];
        activeRecordingModeRef.current = mode;
        startMicMeter(stream);

        const mimeType = pickRecorderMimeType();
        const recorder = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);
        mediaRecorderRef.current = recorder;

        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) {
            audioChunksRef.current.push(ev.data);
          }
        };

        recorder.onstop = async () => {
          const recMode = activeRecordingModeRef.current ?? 'command';
          activeRecordingModeRef.current = null;
          stopMediaStream();

          const chunks = audioChunksRef.current;
          audioChunksRef.current = [];
          if (chunks.length === 0) {
            setVoiceError('No audio captured. Check your microphone input selector.');
            return;
          }

          const finalMime = (recorder.mimeType || mimeType || 'audio/webm').split(';')[0];
          const blob = new Blob(chunks, { type: finalMime });
          if (blob.size < 600) {
            setVoiceError('Recording was too short — hold a bit longer or click to start, speak, then click again.');
            return;
          }

          try {
            const base64 = await blobToBase64(blob);
            onAudioClipRef.current(base64, finalMime, recMode);
          } catch {
            setVoiceError('Could not encode audio recording.');
          }
        };

        recorder.start(120);
        setMicStatusNote(
          mode === 'hum'
            ? 'Recording melody — hum/sing, then click Stop & Transcribe'
            : 'Recording mic audio for Gemini Helium — speak now...',
        );
        return true;
      } catch (err) {
        stopMediaStream();
        const msg = err instanceof Error ? err.message : 'Microphone permission denied.';
        setVoiceError(
          `Mic unavailable (${msg}). Check browser mic permission & macOS System Settings -> Privacy -> Microphone.`,
        );
        return false;
      }
    },
    [refreshDevices, startMicMeter, stopMediaStream],
  );

  const stopAudioRecording = useCallback(() => {
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.requestData();
      } catch {
        // Ignore if unsupported
      }
      rec.stop();
    }
    mediaRecorderRef.current = null;
    setMicStatusNote('');
  }, []);

  const stopSpeechRecognition = useCallback(() => {
    const rec = recognitionRef.current;
    if (rec) {
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        // Ignore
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
      setMicStatusNote('Starting browser speech recognition...');
      pendingPttTranscriptRef.current = '';
      latestInterimRef.current = '';

      const recognition = new Ctor();
      recognition.continuous = continuousMode;
      recognition.interimResults = true;
      recognition.lang = 'en-US';

      recognition.onaudiostart = () => {
        setMicStatusNote(
          continuousMode
            ? 'Mic live — speak a studio command anytime'
            : 'Mic live — speak now...',
        );
      };

      recognition.onspeechstart = () => {
        setMicStatusNote('Hearing speech...');
      };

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
          latestInterimRef.current = interim.trim();
          setInterimTranscript(interim.trim());
          const trimmed = finalSegment.trim();
          if (trimmed.length > 0) {
            latestInterimRef.current = '';
            setInterimTranscript('');
            onTranscriptRef.current(trimmed);
          }
        } else {
          if (finalSegment.trim()) {
            pendingPttTranscriptRef.current =
              `${pendingPttTranscriptRef.current} ${finalSegment.trim()}`.trim();
          }
          latestInterimRef.current = interim.trim();
          setInterimTranscript(`${pendingPttTranscriptRef.current} ${interim}`.trim());
        }
      };

      recognition.onerror = (event) => {
        if (event.error === 'aborted') return;
        if (event.error === 'no-speech') {
          if (!continuousMode) {
            setMicStatusNote('No speech detected yet — check your mic input or speak louder');
          }
          return;
        }
        if (event.error === 'network') {
          setVoiceError(
            'Browser Speech API failed (network error — common in Brave/Arc/offline). Use Hold to Talk in LIVE HELIUM mode for direct mic audio!',
          );
          continuousRef.current = false;
          setIsContinuous(false);
          pttRef.current = false;
          setIsPttActive(false);
          return;
        }
        setVoiceError(`Voice recognition error: ${event.error}`);
        if (
          event.error === 'not-allowed' ||
          event.error === 'service-not-allowed' ||
          event.error === 'audio-capture'
        ) {
          continuousRef.current = false;
          setIsContinuous(false);
          pttRef.current = false;
          setIsPttActive(false);
        }
      };

      recognition.onend = () => {
        if (continuousRef.current) {
          try {
            recognition.start();
          } catch {
            continuousRef.current = false;
            setIsContinuous(false);
          }
          return;
        }

        if (!pttRef.current) {
          const finalCmd = (pendingPttTranscriptRef.current || latestInterimRef.current).trim();
          pendingPttTranscriptRef.current = '';
          latestInterimRef.current = '';
          setInterimTranscript('');
          setMicStatusNote('');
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

  // Push-to-Talk: supports BOTH Hold-to-Talk (hold >= 350ms, release to send) AND Click-to-Toggle (tap to start, tap again to send)!
  const startPushToTalk = useCallback(async () => {
    if (isHumming) return;

    // If user previously latched PTT via quick click, clicking again stops & sends!
    if (pttRef.current) {
      pttRef.current = false;
      setIsPttActive(false);
      if (pttUsingAudioRef.current) {
        stopAudioRecording();
      } else {
        try {
          recognitionRef.current?.stop();
        } catch {
          // Ignore
        }
      }
      return;
    }

    if (continuousRef.current) {
      continuousRef.current = false;
      setIsContinuous(false);
      stopSpeechRecognition();
    }

    pttRef.current = true;
    pttStartedAtRef.current = Date.now();
    setIsPttActive(true);
    setInterimTranscript('');

    // Prefer direct MediaRecorder audio -> Gemini Helium when Live Helium is active (works in all browsers & shows live mic meter!)
    const useDirectAudio = preferDirectAudioRef.current || !speechSupported;
    pttUsingAudioRef.current = useDirectAudio;

    if (useDirectAudio) {
      const started = await startAudioRecording('command');
      if (!started) {
        pttRef.current = false;
        setIsPttActive(false);
      }
    } else {
      const started = startSpeechRecognition(false);
      if (!started) {
        pttRef.current = false;
        setIsPttActive(false);
      }
    }
  }, [
    isHumming,
    speechSupported,
    startAudioRecording,
    startSpeechRecognition,
    stopAudioRecording,
    stopSpeechRecognition,
  ]);

  const releasePushToTalk = useCallback(
    (forceStop = false) => {
      if (!pttRef.current) return;
      const heldMs = Date.now() - pttStartedAtRef.current;

      // Quick click (< 350ms on pointer button): latch recording ON so user can speak hands-free and click again to send
      if (!forceStop && heldMs < 350) {
        setMicStatusNote(
          pttUsingAudioRef.current
            ? 'Recording latched — speak now, then click button again to send'
            : 'Listening latched — speak now, then click button again to send',
        );
        return;
      }

      pttRef.current = false;
      setIsPttActive(false);

      if (pttUsingAudioRef.current) {
        stopAudioRecording();
      } else {
        const rec = recognitionRef.current;
        if (rec) {
          try {
            rec.stop();
          } catch {
            // Ignore
          }
        }
      }
    },
    [stopAudioRecording],
  );

  // Continuous Listening toggle
  const toggleContinuous = useCallback(() => {
    if (!speechSupported) {
      setVoiceError(
        'Continuous SpeechRecognition requires Chrome or Edge. Use Talk / Hold to Talk (direct Gemini audio) instead.',
      );
      return;
    }

    if (continuousRef.current) {
      continuousRef.current = false;
      setIsContinuous(false);
      setInterimTranscript('');
      setMicStatusNote('');
      stopSpeechRecognition();
    } else {
      if (isHumming) {
        setIsHumming(false);
        stopAudioRecording();
      }
      if (pttRef.current) {
        releasePushToTalk(true);
      }
      continuousRef.current = true;
      setIsContinuous(true);
      const started = startSpeechRecognition(true);
      if (!started) {
        continuousRef.current = false;
        setIsContinuous(false);
      }
    }
  }, [
    isHumming,
    releasePushToTalk,
    speechSupported,
    startSpeechRecognition,
    stopAudioRecording,
    stopSpeechRecognition,
  ]);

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
    if (pttRef.current) {
      releasePushToTalk(true);
    }

    const started = await startAudioRecording('hum');
    if (started) {
      setIsHumming(true);
    }
  }, [
    isHumming,
    releasePushToTalk,
    startAudioRecording,
    stopAudioRecording,
    stopSpeechRecognition,
  ]);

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
    micLevel,
    micStatusNote,
    inputDevices,
    selectedDeviceId,
    setSelectedDeviceId,
    refreshDevices,
    clearVoiceError: () => setVoiceError(null),
    startPushToTalk,
    releasePushToTalk,
    toggleContinuous,
    toggleHumCapture,
  };
}
