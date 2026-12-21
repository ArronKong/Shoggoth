import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  companionPanel as host,
  isOpenAILive,
  type CompanionPanel,
} from "../lib/desktop-companion";
import processorUrl from "./companion-voice-processor.js?url&no-inline";

type InputPhase = "starting" | "listening" | "speaking" | "transcribing";

export function useCompanionVoice(
  state: CompanionPanel | undefined,
  setError: (error: string) => void,
) {
  const listenId = state?.listenId;
  const playbackId = state?.playbackId;
  const realtime = !!state?.realtime;
  const duplex = isOpenAILive(state?.realtime) || state?.realtime === "gemini-live-duplex-1";
  const inputRate = state?.inputRate ?? 24000;
  const [input, setInput] = useState<InputPhase>();
  const [playing, setPlaying] = useState<string>();
  const [firstAudioMs, setFirstAudioMs] = useState<number>();
  const lastSpeech = useRef<number | undefined>(undefined);
  const syncInput = useRef<(turnId?: string, resetInput?: boolean) => void>(undefined);
  const cutPlayback = useRef<() => void>(undefined);
  const attachReference = useRef<(stream: MediaStream) => () => void>(undefined);
  const outputActive = useRef(false);
  const blocked = useRef(false);
  // A settings audition must never become a question. Regular replies
  // instead leave the echo-cancelled track armed for a spoken interruption.
  useLayoutEffect(() => {
    blocked.current =
      !!state?.previewing || !!state?.paused || !!state?.compact || !!state?.reconnecting;
    outputActive.current = !!playbackId;
    syncInput.current?.(state?.speechTurnId, state?.resetInput);
  }, [
    state?.previewing,
    state?.paused,
    state?.compact,
    state?.reconnecting,
    playbackId,
    state?.speechTurnId,
    state?.resetInput,
  ]);

  useEffect(() => {
    if (!listenId || !host) {
      setInput(undefined);
      return;
    }
    const bridge = host;
    let closed = false;
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    let processor: AudioWorkletNode | undefined;
    const close = () => {
      if (closed) return;
      closed = true;
      syncInput.current = undefined;
      attachReference.current = undefined;
      stream?.getTracks().forEach((track) => {
        track.stop();
      });
      processor?.port.close();
      processor?.disconnect();
      void context?.close();
    };
    const stop = (error?: string) => {
      if (closed) return;
      close();
      void bridge.request("voiceStop", { id: listenId, error }).catch(() => {});
    };
    const hide = () => stop();
    const open = async () => {
      setFirstAudioMs(undefined);
      lastSpeech.current = undefined;
      setInput("starting");
      const started = await bridge.request("voiceStart", { id: listenId });
      if (closed) return;
      if (!started.result) return stop(started.error || "VOICE_MIC");
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      if (closed) {
        stream.getTracks().forEach((track) => {
          track.stop();
        });
        return;
      }
      const track = stream.getAudioTracks()[0];
      track.enabled = false;
      track.onended = () => stop("VOICE_MIC");
      context = new AudioContext({ sampleRate: inputRate });
      await context.audioWorklet.addModule(processorUrl);
      if (closed) return;
      await context.resume();
      if (closed) return;
      // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
      const node = (processor = new AudioWorkletNode(context, "companion-voice", {
        numberOfInputs: 2,
        channelCount: 1,
        channelCountMode: "explicit",
        processorOptions: { realtime, rate: inputRate, bargeIn: true, duplex },
      }));
      const mic = context;
      attachReference.current = (reference) => {
        const source = mic.createMediaStreamSource(reference);
        source.connect(node, 0, 1);
        return () => source.disconnect();
      };
      let turnId = listenId;
      let confirmed = false;
      let utterance: Promise<{ result?: string; error?: string }> | undefined;
      let speaking = false;
      const sync = (nextId?: string, resetInput?: boolean) => {
        if (closed) return;
        node.port.postMessage(outputActive.current ? "playback" : "drained");
        if (nextId && nextId !== turnId) {
          turnId = nextId;
          if (resetInput) {
            // A dropped utterance must not keep the duplex clock alive or
            // submit the tail of an interrupted sentence as a new request.
            utterance = undefined;
            node.port.postMessage(speaking ? "discard" : "reset");
            speaking = false;
            setInput("listening");
          } else if (!speaking && !blocked.current) {
            if (duplex) {
              utterance = undefined;
              node.port.postMessage("idle");
            }
            setInput("listening");
          }
        }
        const enabled = !blocked.current;
        if (enabled === track.enabled) return;
        if (!enabled) {
          utterance = undefined;
          speaking = false;
        }
        track.enabled = enabled;
        node.port.postMessage(enabled ? "resume" : "pause");
        if (enabled) {
          if (track.readyState !== "live" || mic.state !== "running") return stop("VOICE_MIC");
          if (realtime && !confirmed) {
            confirmed = true;
            void bridge.request("voiceReady", { id: listenId }).then(
              (reply) => {
                if (reply.result !== listenId) stop(reply.error || "VOICE_MIC");
              },
              () => stop("VOICE_INPUT"),
            );
          }
          setInput("listening");
        }
      };
      node.onprocessorerror = () => stop("VOICE_INPUT");
      node.port.onmessage = async ({ data }) => {
        if (closed || !track.enabled || blocked.current) return;
        if (data.type === "speaking") {
          speaking = true;
          setFirstAudioMs(undefined);
          // Stop scheduled Web Audio locally without waiting for IPC. Native
          // GPT-Live hears the overlap and chooses whether to keep speaking.
          if (!duplex) cutPlayback.current?.();
          utterance = bridge
            .request("voiceSpeechStart", { id: listenId })
            .catch(() => ({ error: "VOICE_INPUT" }));
          return setInput("speaking");
        }
        if (data.type !== "turn" && data.type !== "chunk") return stop("VOICE_LONG");
        const pending = utterance;
        if (!pending) return;
        const final = data.type === "turn";
        if (final) {
          speaking = false;
          if (realtime) lastSpeech.current = performance.now() - data.quietMs;
          setInput("transcribing");
        }
        // All chunks, including the pre-roll, wait for the same host-issued
        // identity. Late replies from a canceled utterance can't mute its successor.
        const { result: id, error } = await pending;
        if (closed || utterance !== pending || blocked.current) return;
        if (error === "VOICE_STOPPED") return;
        if (!id) return stop(error);
        try {
          const part = await bridge.request(final ? "voiceTurn" : "voiceChunk", {
            id,
            pcm: data.pcm,
          });
          if (closed || utterance !== pending || part.error === "VOICE_STOPPED") return;
          if (part.error || (realtime && !part.result)) return stop(part.error);
          if (!realtime && final) setInput("listening");
        } catch {
          if (utterance === pending) stop("VOICE_INPUT");
        }
      };
      context.createMediaStreamSource(stream).connect(node);
      node.connect(context.destination); // The worklet's output is silent.
      syncInput.current = sync;
      sync();
    };
    window.addEventListener("pagehide", hide);
    void open().catch(() => stop(stream ? "VOICE_INPUT" : "VOICE_MIC"));
    return () => {
      window.removeEventListener("pagehide", hide);
      close();
    };
  }, [listenId, realtime, inputRate, duplex]);

  // Each ID drains live speech from one turn or an explicit replay. Re-rendering
  // the chat and loading history cannot enqueue speech.
  useEffect(() => {
    if (!playbackId || !host) return;
    const bridge = host;
    const id = playbackId;
    let closed = false;
    let context: AudioContext | undefined;
    let reference: MediaStreamAudioDestinationNode | undefined;
    let detach: (() => void) | undefined;
    const release = () => {
      if (closed) return;
      closed = true;
      if (cutPlayback.current === release) cutPlayback.current = undefined;
      detach?.();
      reference?.stream.getTracks().forEach((track) => {
        track.stop();
      });
      void context?.close();
    };
    cutPlayback.current = release;
    const finish = (error?: string, completed = false) => {
      if (closed) return;
      release();
      void bridge.request("voiceStop", { id, error, completed }).catch(() => {});
    };
    const hide = () => finish();
    const play = async () => {
      context = new AudioContext({ sampleRate: 24000 });
      await context.resume();
      if (closed) return;
      if (attachReference.current) {
        reference = context.createMediaStreamDestination();
        detach = attachReference.current(reference.stream);
      }
      let nextStart = 0;
      let drained = Promise.resolve();
      let error: string | undefined;
      while (!closed) {
        // Bound the queue while continuing to fetch the next sound during playback.
        if (nextStart - context.currentTime > (duplex ? 0.16 : 6)) {
          await new Promise((resolve) => setTimeout(resolve, duplex ? 20 : 250));
          continue;
        }
        const part = await bridge.request("voiceNext", { id });
        if (closed) return;
        if (!part.result) {
          error = part.error || "VOICE_SPEECH";
          break;
        }
        const { audio, pcm, more } = part.result;
        if (!audio.byteLength) break;
        let sound: AudioBuffer;
        if (pcm) {
          const samples = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
          sound = context.createBuffer(1, audio.byteLength / 2, 24000);
          const channel = sound.getChannelData(0);
          for (let i = 0; i < channel.length; i++)
            channel[i] = samples.getInt16(i * 2, true) / 32768;
        } else {
          sound = await context.decodeAudioData(new Uint8Array(audio).buffer);
        }
        if (closed) return;
        const source = context.createBufferSource();
        source.buffer = sound;
        source.connect(context.destination);
        if (reference) source.connect(reference);
        drained = new Promise<void>((resolve) => {
          source.onended = () => resolve();
        });
        if (nextStart <= context.currentTime) nextStart = context.currentTime + 0.06;
        source.start(nextStart);
        if (lastSpeech.current !== undefined && pcm) {
          const start = sound
            .getChannelData(0)
            .findIndex((sample) => Math.abs(sample) > 48 / 32768);
          if (start !== -1) {
            const scheduledMs = 1000 * (nextStart - context.currentTime + start / sound.sampleRate);
            setFirstAudioMs(Math.round(performance.now() - lastSpeech.current + scheduledMs));
            lastSpeech.current = undefined;
          }
        }
        nextStart += sound.duration;
        setPlaying(id);
        if (!more) break;
      }
      await drained;
      if (!closed) finish(error, !error);
    };
    window.addEventListener("pagehide", hide);
    void play().catch(() => finish("VOICE_SPEECH"));
    return () => {
      window.removeEventListener("pagehide", hide);
      release();
    };
  }, [playbackId, duplex]);

  function control(
    action: "voiceListen" | "voiceRead" | "voiceStop",
    id?: string,
    resume?: boolean,
  ) {
    setError("");
    void host
      ?.request(action, id ? { id } : resume ? { resume } : undefined)
      .then((reply) => {
        if (reply.error && reply.error !== "VOICE_STOPPED") setError(reply.error);
      })
      .catch(() => setError("OPEN"));
  }
  const phase = playbackId
    ? playing === playbackId
      ? "playing"
      : "synthesizing"
    : listenId
      ? input || "starting"
      : state?.voiceEnabled
        ? "muted"
        : undefined;
  return {
    phase,
    firstAudioMs,
    listen: () => control("voiceListen"),
    mute: () => control("voiceStop", listenId),
    read: () => control("voiceRead"),
    resume: () => control("voiceRead", undefined, true),
    stopReading: () => control("voiceStop", playbackId),
  };
}
