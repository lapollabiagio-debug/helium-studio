import { useCallback, useEffect, useRef, useState } from 'react';
import * as Tone from 'tone';
import { studioAudioEngine } from '../audio/StudioAudioEngine';

export type VocalRecorderPhase = 'idle' | 'count_in' | 'recording' | 'processing';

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

export interface UseVocalRecorderOptions {
  bpm: number;
  selectedDeviceId: string;
  onVocalRecorded: (buffer: AudioBuffer, bars: 2 | 4) => Promise<void> | void;
}

export function useVocalRecorder({
  bpm,
  selectedDeviceId,
  onVocalRecorded,
}: UseVocalRecorderOptions) {
  const [phase, setPhase] = useState<VocalRecorderPhase>('idle');
  const [countInBeat, setCountInBeat] = useState<number>(0);
  const [recordingProgress, setRecordingProgress] = useState<number>(0);
  const [recordingBars, setRecordingBars] = useState<2 | 4>(2);
  const [error, setError] = useState<string | null>(null);

  const phaseRef = useRef<VocalRecorderPhase>('idle');
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timersRef = useRef<number[]>([]);
  const rafRef = useRef<number>(0);
  const cancelledRef = useRef(false);

  const bpmRef = useRef(bpm);
  const selectedDeviceIdRef = useRef(selectedDeviceId);
  const onVocalRecordedRef = useRef(onVocalRecorded);

  useEffect(() => {
    bpmRef.current = bpm;
    selectedDeviceIdRef.current = selectedDeviceId;
    onVocalRecordedRef.current = onVocalRecorded;
  }, [bpm, selectedDeviceId, onVocalRecorded]);

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
  }, []);

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  const cancelRecording = useCallback(() => {
    cancelledRef.current = true;
    clearTimers();
    const rec = recorderRef.current;
    recorderRef.current = null;
    if (rec && rec.state !== 'inactive') {
      rec.onstop = null;
      try {
        rec.stop();
      } catch {
        // Ignore
      }
    }
    chunksRef.current = [];
    stopStream();
    phaseRef.current = 'idle';
    setPhase('idle');
    setCountInBeat(0);
    setRecordingProgress(0);
  }, [clearTimers, stopStream]);

  const startVocalLoop = useCallback(
    async (bars: 2 | 4) => {
      if (phaseRef.current !== 'idle') {
        cancelRecording();
        return;
      }

      setError(null);
      setRecordingBars(bars);

      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setError('Microphone API unavailable in this browser.');
        return;
      }
      if (typeof MediaRecorder === 'undefined') {
        setError('MediaRecorder is unavailable in this browser.');
        return;
      }

      cancelledRef.current = false;

      let stream: MediaStream;
      try {
        const constraints: MediaTrackConstraints = {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: true,
          ...(selectedDeviceIdRef.current
            ? { deviceId: { exact: selectedDeviceIdRef.current } }
            : {}),
        };
        stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Microphone unavailable.';
        setError(`Vocal mic error (${msg}). Allow mic access or pick a mic in the console below.`);
        return;
      }

      if (cancelledRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = stream;
      const currentBpm = Math.max(60, Math.min(180, bpmRef.current || 122));
      const beatMs = (60 / currentBpm) * 1000;
      const totalRecordMs = bars * 4 * beatMs;

      phaseRef.current = 'count_in';
      setPhase('count_in');
      setCountInBeat(4);
      setRecordingProgress(0);

      // 1-bar (4-beat) visual + audible count-in: 4, 3, 2, 1 -> REC
      for (let b = 0; b < 4; b += 1) {
        const countdownNum = 4 - b;
        const tId = window.setTimeout(() => {
          if (cancelledRef.current) return;
          setCountInBeat(countdownNum);
          void studioAudioEngine.playCountInClick(b === 0);
        }, Math.round(b * beatMs));
        timersRef.current.push(tId);
      }

      const startRecTimer = window.setTimeout(() => {
        if (cancelledRef.current || !streamRef.current) return;

        const mimeType = pickRecorderMimeType();
        let recorder: MediaRecorder;
        try {
          recorder = mimeType
            ? new MediaRecorder(streamRef.current, { mimeType })
            : new MediaRecorder(streamRef.current);
        } catch {
          setError('Could not initialize MediaRecorder for vocal capture.');
          cancelRecording();
          return;
        }

        chunksRef.current = [];
        recorderRef.current = recorder;
        phaseRef.current = 'recording';
        setPhase('recording');
        setCountInBeat(0);

        const recStartedAt = performance.now();

        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) chunksRef.current.push(ev.data);
        };

        recorder.onstop = async () => {
          clearTimers();
          stopStream();
          recorderRef.current = null;

          if (cancelledRef.current) {
            chunksRef.current = [];
            return;
          }

          phaseRef.current = 'processing';
          setPhase('processing');

          try {
            const chunks = chunksRef.current;
            chunksRef.current = [];
            const finalMime = (recorder.mimeType || mimeType || 'audio/webm').split(';')[0];
            const blob = new Blob(chunks, { type: finalMime });
            if (blob.size < 400) {
              throw new Error('Recorded vocal clip was empty.');
            }
            await studioAudioEngine.init();
            const arrBuf = await blob.arrayBuffer();
            const rawCtx = Tone.getContext().rawContext;
            const decoded = await rawCtx.decodeAudioData(arrBuf.slice(0));
            await onVocalRecordedRef.current(decoded, bars);
          } catch (err) {
            setError(
              err instanceof Error
                ? `Could not decode vocal loop: ${err.message}`
                : 'Could not decode recorded vocal loop.',
            );
          } finally {
            phaseRef.current = 'idle';
            setPhase('idle');
            setRecordingProgress(0);
          }
        };

        const tickProgress = () => {
          if (cancelledRef.current || phaseRef.current !== 'recording') return;
          const pct = Math.min(1, (performance.now() - recStartedAt) / totalRecordMs);
          setRecordingProgress(pct);
          if (pct < 1) {
            rafRef.current = requestAnimationFrame(tickProgress);
          }
        };
        rafRef.current = requestAnimationFrame(tickProgress);

        recorder.start(100);

        const stopRecTimer = window.setTimeout(() => {
          if (cancelledRef.current) return;
          if (recorder.state !== 'inactive') {
            try {
              recorder.requestData();
            } catch {
              // Ignore
            }
            recorder.stop();
          }
        }, Math.round(totalRecordMs));
        timersRef.current.push(stopRecTimer);
      }, Math.round(4 * beatMs));

      timersRef.current.push(startRecTimer);
    },
    [cancelRecording, clearTimers, stopStream],
  );

  useEffect(() => {
    return () => {
      cancelRecording();
    };
  }, [cancelRecording]);

  return {
    phase,
    countInBeat,
    recordingProgress,
    recordingBars,
    error,
    clearError: () => setError(null),
    startVocalLoop,
    cancelRecording,
  };
}
