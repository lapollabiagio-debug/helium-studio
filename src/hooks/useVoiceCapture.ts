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
  /** When true (Live Gemini Helium active), both Talk and Continuous Listening use direct mic audio -> Gemini Helium */
  preferDirectAudio: boolean;
  onTranscriptCommand: (transcript: string) => void;
  onAudioClip: (audioBase64: string, mimeType: string, mode: 'command' | 'hum') => void;
  onMicActiveChange?: (active: boolean) => void;
}

export function useVoiceCapture({
  preferDirectAudio,
  onTranscriptCommand,
  onAudioClip,
  onMicActiveChange,
}: UseVoiceCaptureOptions) {
  const [speechSupported] = useState<boolean>(() => Boolean(getSpeechRecognitionCtor()));
  const [isPttActive, setIsPttActive] = useState(false);
  const [isContinuous, setIsContinuous] = useState(false);
  const [isHumming, setIsHumming] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [micStatusNote, setMicStatusNote] = useState('');
  const [activeDeviceLabel, setActiveDeviceLabel] = useState('');
  const [inputDevices, setInputDevices] = useState<AudioInputDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const continuousRef = useRef(false);
  const continuousUsingVadRef = useRef(false);
  const pttRef = useRef(false);
  const pttUsingAudioRef = useRef(false);
  const pendingPttTranscriptRef = useRef('');
  const latestInterimRef = useRef('');

  // Direct MediaRecorder refs (used by Talk, Hum Melody, and VAD Continuous Listening)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const activeRecordingModeRef = useRef<'command' | 'hum' | null>(null);
  const peakMicLevelRef = useRef(0);

  // VAD Continuous Listening state refs
  const vadRecordingRef = useRef(false);
  const vadRecorderRef = useRef<MediaRecorder | null>(null);
  const vadChunksRef = useRef<Blob[]>([]);
  const vadStartAtRef = useRef(0);
  const vadLastSpeechAtRef = useRef(0);
  const vadCooldownUntilRef = useRef(0);
  const vadSpeechFramesRef = useRef(0);

  // Live microphone level meter nodes
  const meterCtxRef = useRef<AudioContext | null>(null);
  const meterRafRef = useRef<number>(0);

  const onTranscriptRef = useRef(onTranscriptCommand);
  const onAudioClipRef = useRef(onAudioClip);
  const onMicActiveRef = useRef(onMicActiveChange);
  const preferDirectAudioRef = useRef(preferDirectAudio);
  const selectedDeviceIdRef = useRef(selectedDeviceId);

  useEffect(() => {
    onTranscriptRef.current = onTranscriptCommand;
    onAudioClipRef.current = onAudioClip;
    onMicActiveRef.current = onMicActiveChange;
    preferDirectAudioRef.current = preferDirectAudio;
    selectedDeviceIdRef.current = selectedDeviceId;
  }, [onTranscriptCommand, onAudioClip, onMicActiveChange, preferDirectAudio, selectedDeviceId]);

  useEffect(() => {
    onMicActiveRef.current?.(isPttActive || isHumming);
  }, [isPttActive, isHumming]);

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
      // Ignore before permission grant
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

  const stopVadRecorder = useCallback((discard = false) => {
    const rec = vadRecorderRef.current;
    vadRecordingRef.current = false;
    vadRecorderRef.current = null;
    if (rec && rec.state !== 'inactive') {
      if (discard) {
        rec.onstop = null;
        vadChunksRef.current = [];
      }
      try {
        rec.stop();
      } catch {
        // Ignore
      }
    }
  }, []);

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

  const stopMediaStream = useCallback(() => {
    stopVadRecorder(true);
    stopMicMeter();
    mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    mediaStreamRef.current = null;
    setActiveDeviceLabel('');
  }, [stopMicMeter, stopVadRecorder]);

  const startVadPhraseClip = useCallback(() => {
    const stream = mediaStreamRef.current;
    if (!stream || vadRecordingRef.current) return;

    const mimeType = pickRecorderMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch {
      return;
    }

    vadChunksRef.current = [];
    vadRecordingRef.current = true;
    vadStartAtRef.current = Date.now();
    vadLastSpeechAtRef.current = Date.now();
    vadRecorderRef.current = recorder;
    setMicStatusNote('Hearing your voice... pause to send to Gemini Helium');

    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) vadChunksRef.current.push(ev.data);
    };

    recorder.onstop = async () => {
      const chunks = vadChunksRef.current;
      vadChunksRef.current = [];
      vadRecordingRef.current = false;
      vadRecorderRef.current = null;

      if (continuousRef.current && continuousUsingVadRef.current) {
        setMicStatusNote('Continuous listening (Gemini Audio) — speak any command anytime');
      }

      if (chunks.length === 0) return;
      const finalMime = (recorder.mimeType || mimeType || 'audio/webm').split(';')[0];
      const blob = new Blob(chunks, { type: finalMime });
      if (blob.size < 1800) return; // Ignore tiny clicks/transients
      vadCooldownUntilRef.current = Date.now() + 4000;

      try {
        const base64 = await blobToBase64(blob);
        onAudioClipRef.current(base64, finalMime, 'command');
      } catch {
        // Ignore encoding failure on transient clip
      }
    };

    recorder.start(120);
  }, []);

  const startMicMeter = useCallback(
    (stream: MediaStream) => {
      stopMicMeter();
      peakMicLevelRef.current = 0;
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => {});
        }
        meterCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);
        const buf = new Float32Array(analyser.fftSize);

        const tick = () => {
          analyser.getFloatTimeDomainData(buf);
          let peak = 0;
          let sumSq = 0;
          for (let i = 0; i < buf.length; i += 1) {
            const v = Math.abs(buf[i]);
            if (v > peak) peak = v;
            sumSq += v * v;
          }
          const rms = Math.sqrt(sumSq / buf.length);
          const scaled = Math.min(1, Math.max(peak * 1.6, rms * 6));
          if (scaled > peakMicLevelRef.current) {
            peakMicLevelRef.current = scaled;
          }
          setMicLevel(scaled);

          // Hands-free VAD auto-capture when Continuous Listening is using Direct Gemini Audio
          if (continuousRef.current && continuousUsingVadRef.current) {
            const now = Date.now();
            if (!vadRecordingRef.current) {
              if (now >= vadCooldownUntilRef.current && scaled > 0.16) {
                vadSpeechFramesRef.current += 1;
                if (vadSpeechFramesRef.current >= 10) {
                  vadSpeechFramesRef.current = 0;
                  startVadPhraseClip();
                }
              } else {
                vadSpeechFramesRef.current = 0;
              }
            } else {
              if (scaled > 0.09) {
                vadLastSpeechAtRef.current = now;
              }
              const silenceMs = now - vadLastSpeechAtRef.current;
              const elapsedMs = now - vadStartAtRef.current;
              if ((silenceMs > 1200 && elapsedMs > 700) || elapsedMs > 8500) {
                stopVadRecorder(false);
              }
            }
          }

          meterRafRef.current = requestAnimationFrame(tick);
        };
        meterRafRef.current = requestAnimationFrame(tick);
      } catch {
        // Non-fatal
      }
    },
    [startVadPhraseClip, stopMicMeter, stopVadRecorder],
  );

  const openMicStream = useCallback(async (): Promise<MediaStream | null> => {
    setVoiceError(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setVoiceError('Microphone API unavailable — open http://localhost:5173 in Chrome.');
      return null;
    }

    stopMediaStream();

    try {
      const constraints: MediaTrackConstraints = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: true,
        ...(selectedDeviceIdRef.current ? { deviceId: { exact: selectedDeviceIdRef.current } } : {}),
      };
      const stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
      mediaStreamRef.current = stream;

      const track = stream.getAudioTracks()[0];
      if (track?.label) {
        setActiveDeviceLabel(track.label);
      }
      void refreshDevices();
      startMicMeter(stream);
      return stream;
    } catch (err) {
      stopMediaStream();
      const msg = err instanceof Error ? err.message : 'Microphone permission denied.';
      setVoiceError(
        `Mic blocked (${msg}). In Chrome click the tune icon left of localhost:5173 -> Allow Microphone, and check macOS System Settings -> Privacy & Security -> Microphone -> Google Chrome.`,
      );
      return null;
    }
  }, [refreshDevices, startMicMeter, stopMediaStream]);

  const startAudioRecording = useCallback(
    async (mode: 'command' | 'hum') => {
      setMicStatusNote('Opening microphone...');
      const stream = await openMicStream();
      if (!stream) {
        setMicStatusNote('');
        return false;
      }

      audioChunksRef.current = [];
      activeRecordingModeRef.current = mode;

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
        const peak = peakMicLevelRef.current;
        activeRecordingModeRef.current = null;
        stopMediaStream();

        const chunks = audioChunksRef.current;
        audioChunksRef.current = [];
        if (chunks.length === 0) {
          setVoiceError('No audio captured. Check your selected microphone in the dropdown above.');
          return;
        }

        const finalMime = (recorder.mimeType || mimeType || 'audio/webm').split(';')[0];
        const blob = new Blob(chunks, { type: finalMime });
        if (blob.size < 500) {
          setVoiceError('Recording was too short. Click Start Talking, speak a phrase, then click Stop & Send.');
          return;
        }

        if (peak < 0.004) {
          setVoiceError(
            'Selected mic input was completely silent. Pick "MacBook Pro Microphone" in the dropdown above and try again.',
          );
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
          ? 'Hum/sing now, then click Stop & Transcribe'
          : 'Recording audio for Gemini Helium — speak, then click Stop & Send',
      );
      return true;
    },
    [openMicStream, stopMediaStream],
  );

  const stopAudioRecording = useCallback(() => {
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.requestData();
      } catch {
        // Ignore
      }
      rec.stop();
    } else {
      stopMediaStream();
    }
    mediaRecorderRef.current = null;
    setMicStatusNote('');
  }, [stopMediaStream]);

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
    async (continuousMode: boolean) => {
      const Ctor = getSpeechRecognitionCtor();
      if (!Ctor) return false;

      stopMediaStream();
      stopSpeechRecognition();
      setVoiceError(null);
      setMicStatusNote('Starting Chrome speech recognition...');
      pendingPttTranscriptRef.current = '';
      latestInterimRef.current = '';

      const recognition = new Ctor();
      recognition.continuous = continuousMode;
      recognition.interimResults = true;
      recognition.lang = 'en-US';

      recognition.onaudiostart = () => {
        setMicStatusNote(
          continuousMode
            ? 'Chrome mic live — speak a studio command anytime'
            : 'Chrome mic live — speak clearly, then click Stop & Send',
        );
      };

      recognition.onspeechstart = () => {
        setMicStatusNote('Hearing your voice...');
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
          setMicStatusNote('No speech detected yet — check your macOS default input mic & speak clearly');
          return;
        }
        if (event.error === 'network') {
          setVoiceError(
            'Chrome Speech API returned a network error. Switch header to LIVE HELIUM (with GEMINI_API_KEY in .env) for direct Gemini mic audio.',
          );
        } else {
          setVoiceError(`Chrome Speech API error: ${event.error}`);
        }
        continuousRef.current = false;
        setIsContinuous(false);
        pttRef.current = false;
        setIsPttActive(false);
      };

      recognition.onend = () => {
        if (continuousRef.current && !continuousUsingVadRef.current) {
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
          } else {
            setVoiceError(
              'Chrome Speech API heard no words. Switch header to LIVE HELIUM (with GEMINI_API_KEY in .env) so Talk & Continuous Listening use direct Gemini Helium audio like Hum Melody!',
            );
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
    [stopMediaStream, stopSpeechRecognition],
  );

  const stopContinuous = useCallback(() => {
    continuousRef.current = false;
    setIsContinuous(false);
    setInterimTranscript('');
    setMicStatusNote('');
    if (continuousUsingVadRef.current) {
      continuousUsingVadRef.current = false;
      stopMediaStream();
    } else {
      stopSpeechRecognition();
    }
  }, [stopMediaStream, stopSpeechRecognition]);

  const stopTalk = useCallback(() => {
    if (!pttRef.current) return;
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
  }, [stopAudioRecording]);

  const toggleTalk = useCallback(async () => {
    if (isHumming) return;

    if (pttRef.current) {
      stopTalk();
      return;
    }

    if (continuousRef.current) {
      stopContinuous();
    }

    pttRef.current = true;
    setIsPttActive(true);
    setInterimTranscript('');

    const useDirectAudio = preferDirectAudioRef.current || !speechSupported;
    pttUsingAudioRef.current = useDirectAudio;

    const started = useDirectAudio
      ? await startAudioRecording('command')
      : await startSpeechRecognition(false);

    if (!started) {
      pttRef.current = false;
      setIsPttActive(false);
    }
  }, [
    isHumming,
    speechSupported,
    startAudioRecording,
    startSpeechRecognition,
    stopContinuous,
    stopTalk,
  ]);

  const startSpacePtt = useCallback(async () => {
    if (pttRef.current || isHumming) return;
    await toggleTalk();
  }, [isHumming, toggleTalk]);

  const stopSpacePtt = useCallback(() => {
    if (!pttRef.current) return;
    stopTalk();
  }, [stopTalk]);

  // Continuous Listening: uses Direct Gemini Audio + VAD when Live Helium is active (same reliable pipeline as Hum Melody!), or Chrome Speech in Demo mode
  const toggleContinuous = useCallback(async () => {
    if (continuousRef.current) {
      stopContinuous();
      return;
    }

    if (isHumming) {
      setIsHumming(false);
      stopAudioRecording();
    }
    if (pttRef.current) {
      stopTalk();
    }

    const useVadDirectAudio = preferDirectAudioRef.current || !speechSupported;
    continuousRef.current = true;
    continuousUsingVadRef.current = useVadDirectAudio;
    setIsContinuous(true);

    if (useVadDirectAudio) {
      setMicStatusNote('Opening mic for hands-free Gemini Audio...');
      const stream = await openMicStream();
      if (!stream) {
        continuousRef.current = false;
        continuousUsingVadRef.current = false;
        setIsContinuous(false);
        setMicStatusNote('');
        return;
      }
      setMicStatusNote('Continuous listening (Gemini Audio) — speak any command anytime');
    } else {
      const started = await startSpeechRecognition(true);
      if (!started) {
        continuousRef.current = false;
        setIsContinuous(false);
      }
    }
  }, [
    isHumming,
    openMicStream,
    speechSupported,
    startSpeechRecognition,
    stopAudioRecording,
    stopContinuous,
    stopTalk,
  ]);

  // Hum / Sing Melody capture (records audio clip -> Gemini Helium transcribe_melody)
  const toggleHumCapture = useCallback(async () => {
    if (isHumming) {
      setIsHumming(false);
      stopAudioRecording();
      return;
    }

    if (continuousRef.current) {
      stopContinuous();
    }
    if (pttRef.current) {
      stopTalk();
    }

    const started = await startAudioRecording('hum');
    if (started) {
      setIsHumming(true);
    }
  }, [isHumming, startAudioRecording, stopAudioRecording, stopContinuous, stopTalk]);

  useEffect(() => {
    return () => {
      continuousRef.current = false;
      continuousUsingVadRef.current = false;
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
    activeDeviceLabel,
    inputDevices,
    selectedDeviceId,
    setSelectedDeviceId,
    clearVoiceError: () => setVoiceError(null),
    toggleTalk,
    startSpacePtt,
    stopSpacePtt,
    toggleContinuous,
    toggleHumCapture,
  };
}
