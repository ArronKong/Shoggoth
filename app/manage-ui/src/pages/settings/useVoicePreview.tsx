import { useEffect, useRef, useState } from "react";
import { companionSettings as host, companionError } from "../../lib/desktop-companion";
import styles from "./SettingsCompanion.module.css";

export function useVoicePreview(action: "voiceTest" | "realtimeTest", zh: boolean) {
  const [testing, setTesting] = useState(false);
  const [sample, setSample] = useState("");
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const player = useRef<HTMLAudioElement>(null);
  const pending = useRef<symbol>();
  const cancel = () => {
    if (pending.current && action === "realtimeTest")
      void host?.request("realtimeCancel").catch(() => {});
    pending.current = undefined;
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => cancel, [action]);
  // Settings tabs stay mounted while the language changes in General.
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve baseline hook dependencies
  useEffect(reset, [zh]);
  useEffect(() => {
    const audio = player.current;
    if (!sample || !audio) return;
    let timer: ReturnType<typeof setTimeout>;
    const hold = () => {
      clearTimeout(timer);
      void host?.request("voicePreview", true).catch(() => {});
    };
    const release = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void host?.request("voicePreview", false).catch(() => {});
      }, 280);
    };
    audio.addEventListener("play", hold);
    audio.addEventListener("pause", release);
    if (!audio.paused) hold();
    return () => {
      audio.removeEventListener("play", hold);
      audio.removeEventListener("pause", release);
      audio.pause();
      clearTimeout(timer);
      void host?.request("voicePreview", false).catch(() => {});
      URL.revokeObjectURL(sample);
    };
  }, [sample]);

  function reset() {
    cancel();
    setTesting(false);
    setSample("");
    setError("");
  }
  async function play(draft: unknown) {
    if (!host || pending.current) return;
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const token = (pending.current = Symbol());
    setTesting(true);
    setError("");
    setSample("");
    try {
      const reply = await host.request(action, draft);
      if (pending.current !== token || !form.current || form.current.closest("[hidden]")) return;
      if (!reply.result) {
        setError(reply.error || "VOICE_SPEECH");
        return;
      }
      const audio = new Blob([new Uint8Array(reply.result.sample)], { type: "audio/wav" });
      setSample(URL.createObjectURL(audio));
    } catch {
      if (pending.current === token) setError("VOICE_NETWORK");
    } finally {
      if (pending.current === token) {
        pending.current = undefined;
        setTesting(false);
      }
    }
  }
  return {
    form,
    reset,
    testing,
    play,
    player: (
      <>
        {sample && (
          // biome-ignore lint/a11y/useMediaCaption: preserve baseline media element
          <audio
            ref={player}
            aria-label={zh ? "音色试听" : "Voice preview"}
            controls
            autoPlay
            src={sample}
            onError={() => setError("VOICE_SPEECH")}
          />
        )}
        {error && (
          <div role="alert" className={styles.error}>
            {companionError(error, zh)}
          </div>
        )}
      </>
    ),
  };
}
