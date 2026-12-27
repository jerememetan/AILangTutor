import { useCallback, useEffect, useRef, useState } from 'react';
import { pcmAudioType, pcmSampleRate } from './lesson-contract';
import { accountFetch } from '../account/client';

type Status = 'idle' | 'loading' | 'playing' | 'paused' | 'blocked' | 'error';

export function useStreamingTutorAudio(path: string | undefined, sound: boolean, format: 'pcm' | 'encoded' = 'pcm') {
  const [state, setState] = useState<{ path: string; status: Status }>();
  const [attempt, setAttempt] = useState(0);
  const [startedPath, setStartedPath] = useState<string>();
  const contextRef = useRef<AudioContext | null>(null);
  const player = useRef<{ play: () => void; pause: () => void; dispose: () => void } | null>(null);
  const mouth = useRef(0);

  const stop = useCallback(() => {
    player.current?.dispose();
    player.current = null;
    mouth.current = 0;
  }, []);

  useEffect(() => () => {
    stop();
    const context = contextRef.current;
    contextRef.current = null;
    if (context) void context.close().catch(() => {});
  }, [stop]);

  useEffect(() => {
    if (!path || !sound) return;
    const update = (status: Status) => setState({ path, status });
    let context: AudioContext;
    try {
      context = contextRef.current ??= new AudioContext();
    } catch {
      update('error');
      return;
    }

    const controller = new AbortController();
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;
    analyser.connect(context.destination);
    const samples = new Float32Array(analyser.fftSize);
    const sources = new Set<AudioBufferSourceNode>();
    let frame = 0;
    let nextStart = 0;
    let firstStart: number | undefined;
    let notifiedStart = false;
    let lastByte: number | undefined;
    let started = false;
    let finished = false;

    const notifyStart = () => {
      if (!notifiedStart && firstStart !== undefined && context.currentTime >= firstStart) {
        notifiedStart = true;
        setStartedPath(path);
      }
    };
    const animate = () => {
      notifyStart();
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      const level = Math.sqrt(sum / samples.length);
      mouth.current += (Math.min(0.92, Math.max(0, level - 0.008) * 5) - mouth.current) * 0.52;
      frame = window.requestAnimationFrame(animate);
    };
    const silence = () => {
      window.cancelAnimationFrame(frame);
      frame = 0;
      mouth.current = 0;
    };
    const dispose = () => {
      controller.abort();
      context.removeEventListener('statechange', begin);
      for (const source of sources) {
        source.onended = null;
        source.stop();
        source.disconnect();
      }
      sources.clear();
      analyser.disconnect();
      silence();
    };
    const settle = () => {
      if (sources.size || controller.signal.aborted) return;
      silence();
      if (finished) update('idle');
    };

    function queue(chunk: Uint8Array) {
      let bytes = chunk;
      if (lastByte !== undefined) {
        bytes = new Uint8Array(chunk.length + 1);
        bytes[0] = lastByte;
        bytes.set(chunk, 1);
      }
      lastByte = bytes.length % 2 ? bytes[bytes.length - 1] : undefined;
      const count = Math.floor(bytes.length / 2);
      if (!count) return;
      const data = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
      const buffer = context.createBuffer(1, count, pcmSampleRate);
      const channel = buffer.getChannelData(0);
      for (let index = 0; index < count; index++) channel[index] = data.getInt16(index * 2, true) / 32768;
      queueBuffer(buffer);
    }

    function queueBuffer(buffer: AudioBuffer) {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(analyser);
      sources.add(source);
      source.onended = () => {
        notifyStart();
        sources.delete(source);
        source.disconnect();
        settle();
      };
      if (nextStart <= context.currentTime) nextStart = context.currentTime + 0.045;
      firstStart ??= nextStart;
      source.start(nextStart);
      nextStart += buffer.duration;
      update('playing');
      if (!frame) animate();
    }

    async function streamAudio(url: string) {
      try {
        const response = await accountFetch(url, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(35_000)]),
        });
        const contentType = response.headers.get('content-type') ?? '';
        if (!response.ok || !response.body || (format === 'pcm' ? contentType !== pcmAudioType : !contentType.startsWith('audio/'))) {
          throw new Error('Tutor voice unavailable.');
        }
        if (format === 'encoded') {
          const buffer = await context.decodeAudioData(await response.arrayBuffer());
          if (controller.signal.aborted) return;
          queueBuffer(buffer);
        } else {
          const reader = response.body.getReader();
          try {
            while (!controller.signal.aborted) {
              const { done, value } = await reader.read();
              if (done || controller.signal.aborted) break;
              if (value.length) queue(value);
            }
          } finally {
            reader.releaseLock();
          }
        }
        if (controller.signal.aborted) return;
        if (!nextStart || lastByte !== undefined) throw new Error('Tutor audio was incomplete.');
        finished = true;
        settle();
      } catch {
        if (controller.signal.aborted) return;
        dispose();
        update('error');
      }
    }

    function begin() {
      if (!path || started || controller.signal.aborted || context.state !== 'running') return;
      started = true;
      update('loading');
      void streamAudio(path);
    }
    const play = () => {
      const resuming = started && sources.size > 0;
      if (context.state === 'running') begin();
      else void context.resume().then(() => {
        if (controller.signal.aborted) return;
        if (resuming) {
          update('playing');
          if (!frame) animate();
        } else begin();
      }).catch(() => {
        if (!controller.signal.aborted) update('blocked');
      });
    };
    const pause = () => {
      if (!started || controller.signal.aborted || context.state !== 'running') return;
      void context.suspend().then(() => {
        if (controller.signal.aborted) return;
        silence();
        update('paused');
      }).catch(() => {
        if (!controller.signal.aborted) {
          dispose();
          update('error');
        }
      });
    };
    context.addEventListener('statechange', begin);
    player.current = { play, pause, dispose };
    if (context.state !== 'running') update('blocked');
    play();
    return stop;
  }, [path, sound, format, attempt, stop]);

  const status = !path || !sound ? 'idle' : state?.path === path ? state.status : 'loading';
  return {
    mouth, status, stop, playbackStarted: Boolean(path && startedPath === path),
    pause: () => { if (status === 'playing') player.current?.pause(); },
    play: () => {
      if (status === 'blocked' || status === 'paused') player.current?.play();
      else setAttempt((current) => current + 1);
    },
  };
}
