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
  /** When true (Live Gemini Helium active), Talk records direct mic audio for Gemini Helium */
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
  const pttRef = useRef(false);
  const pttUsingAudioRef = useRef(false);
  const pendingPttTranscriptRef = useRef('');
  const latestInterimRef = useRef('');

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const activeRecordingModeRef = useRef<'command' | 'hum' | null>(null);
  const peakMicLevelRef = useRef(0);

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
    stopMicMeter();
    mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    mediaStreamRef.current = null;
    setActiveDeviceLabel('');
  }, [stopMicMeter]);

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
          const scaled = Math.min(1, rms * 5.2);
          if (scaled > peakMicLevelRef.current) {
            peakMicLevelRef.current = scaled;
          }
          setMicLevel(scaled);
          meterRafRef.current = requestAnimationFrame(tick);
        };
        meterRafRef.current = requestAnimationFrame(tick);
      } catch {
        // Non-fatal
      }
    },
    [stopMicMeter],
  );

  /**
   * Opens getUserMedia cleanly (guarantees Chrome mic permission prompt + live MIC IN meter + device list).
   */
  const openMicStream = useCallback(async (): Promise<MediaStream | null> => {
    setVoiceError(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setVoiceError('Microphone API unavailable — open http://localhost:5173 in Chrome.');
      return null;
    }

    stopMediaStream();

    try {
      const constraints: MediaTrackConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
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
        `Mic blocked (${msg}). In Chrome click the lock/tune icon next to localhost:5173 -> Allow Microphone, and check macOS System Settings -> Privacy & Security -> Microphone -> Chrome.`,
      );
      return null;
    }
  }, [refreshDevices, startMicMeter, stopMediaStream]);

  const startAudioRecording = useCallback(
    async (mode: 'command' | 'hum') => {
      setMicStatusNote('Requesting microphone...');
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
          setVoiceError('No audio captured. Check your selected microphone above.');
          return;
        }

        if (peak < 0.015) {
          setVoiceError(
            'Mic received silence (0% input). Pick "MacBook Pro Microphone" in the dropdown above or check macOS System Settings -> Privacy & Security -> Microphone -> Google Chrome.',
          );
          return;
        }

        const finalMime = (recorder.mimeType || mimeType || 'audio/webm').split(';')[0];
        const blob = new Blob(chunks, { type: finalMime });
        if (blob.size < 600) {
          setVoiceError('Recording was too short. Click Talk, speak a full sentence, then click Stop & Send.');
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
          : 'Speak your command, then click Stop & Send',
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

      // Open mic stream first so Chrome prompts for permission & shows live MIC IN level!
      const stream = await openMicStream();
      if (!stream) return false;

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
            ? 'Mic live — speak a studio command anytime'
            : 'Mic live — speak now, then click Stop & Send',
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
          setMicStatusNote(
            peakMicLevelRef.current < 0.015
              ? 'Mic input is 0% — pick your MacBook Mic in the dropdown above'
              : 'No words recognized yet — speak clearly and pause',
          );
          return;
        }
        if (event.error === 'network') {
          setVoiceError(
            'Chrome Speech API returned a network error. Switch to LIVE HELIUM mode so Talk uses direct Gemini audio instead.',
          );
        } else {
          setVoiceError(`Chrome Speech API error: ${event.error}`);
        }
        continuousRef.current = false;
        setIsContinuous(false);
        pttRef.current = false;
        setIsPttActive(false);
        stopMediaStream();
      };

      recognition.onend = () => {
        if (continuousRef.current) {
          try {
            recognition.start();
          } catch {
            continuousRef.current = false;
            setIsContinuous(false);
            stopMediaStream();
          }
          return;
        }

        if (!pttRef.current) {
          const finalCmd = (pendingPttTranscriptRef.current || latestInterimRef.current).trim();
          const peak = peakMicLevelRef.current;
          pendingPttTranscriptRef.current = '';
          latestInterimRef.current = '';
          setInterimTranscript('');
          setMicStatusNote('');
          stopMediaStream();

          if (finalCmd) {
            onTranscriptRef.current(finalCmd);
          } else if (peak < 0.015) {
            setVoiceError(
              'Mic received silence (0% input). Pick "MacBook Pro Microphone" in the dropdown above or check macOS System Settings -> Privacy & Security -> Microphone -> Google Chrome.',
            );
          } else {
            setVoiceError(
              'Audio reached the mic, but Chrome Speech API returned no words. Switch to LIVE HELIUM mode for direct Gemini Helium audio transcription!',
            );
          }
        }
      };

      recognitionRef.current = recognition;
      try {
        recognition.start();
        return true;
      } catch {
        stopMediaStream();
        setVoiceError('Unable to start browser speech recognition.');
        return false;
      }
    },
    [openMicStream, stopMediaStream, stopSpeechRecognition],
  );

  // Stop active Talk session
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
          stopMediaStream();
        }
      } else {
        stopMediaStream();
      }
    }
  }, [stopAudioRecording, stopMediaStream]);

  // Start Talk session (or toggle off if already active)
  const toggleTalk = useCallback(async () => {
    if (isHumming) return;

    if (pttRef.current) {
      stopTalk();
      return;
    }

    if (continuousRef.current) {
      continuousRef.current = false;
      setIsContinuous(false);
      stopSpeechRecognition();
      stopMediaStream();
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
    stopMediaStream,
    stopSpeechRecognition,
    stopTalk,
  ]);

  // Spacebar Push-to-Talk helpers
  const startSpacePtt = useCallback(async () => {
    if (pttRef.current || isHumming) return;
    await toggleTalk();
  }, [isHumming, toggleTalk]);

  const stopSpacePtt = useCallback(() => {
    if (!pttRef.current) return;
    stopTalk();
  }, [stopTalk]);

  // Continuous Listening toggle
  const toggleContinuous = useCallback(async () => {
    if (!speechSupported) {
      setVoiceError('Continuous Listening requires Chrome or Edge. Use Start Talking instead.');
      return;
    }

    if (continuousRef.current) {
      continuousRef.current = false;
      setIsContinuous(false);
      setInterimTranscript('');
      setMicStatusNote('');
      stopSpeechRecognition();
      stopMediaStream();
    } else {
      if (isHumming) {
        setIsHumming(false);
        stopAudioRecording();
      }
      if (pttRef.current) {
        stopTalk();
      }
      continuousRef.current = true;
      setIsContinuous(true);
      const started = await startSpeechRecognition(true);
      if (!started) {
        continuousRef.current = false;
        setIsContinuous(false);
      }
    }
  }, [
    isHumming,
    speechSupported,
    startSpeechRecognition,
    stopAudioRecording,
    stopMediaStream,
    stopSpeechRecognition,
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
      continuousRef.current = false;
      setIsContinuous(false);
      stopSpeechRecognition();
      stopMediaStream();
    }
    if (pttRef.current) {
      stopTalk();
    }

    const started = await startAudioRecording('hum');
    if (started) {
      setIsHumming(true);
    }
  }, [
    isHumming,
    startAudioRecording,
    stopAudioRecording,
    stopMediaStream,
    stopSpeechRecognition,
    stopTalk,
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
