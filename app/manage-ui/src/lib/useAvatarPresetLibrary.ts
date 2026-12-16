import { useEffect, useState } from "react";
import { listAvatarPresets } from "./avatar";

type Library = { ids: string[]; batch: string[]; initialPresetId?: string };

function sample(ids: string[], size: number, previous: string[] = []) {
  const choices = ids.filter((id) => !previous.includes(id));
  for (let i = 0; i < Math.min(size, choices.length); i++) {
    const j = i + Math.floor(Math.random() * (choices.length - i));
    [choices[i], choices[j]] = [choices[j], choices[i]];
  }
  return choices.concat(previous).slice(0, size);
}

export function useAvatarPresetLibrary(size: number) {
  const [attempt, setAttempt] = useState(0);
  const [library, setLibrary] = useState<Library | "unavailable" | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    const controller = new AbortController();
    void listAvatarPresets(controller.signal)
      .then((ids) => {
        if (controller.signal.aborted) return;
        const batch = sample(ids, size);
        setLibrary({ ids, batch, initialPresetId: batch[0] });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLibrary("unavailable");
      });
    return () => controller.abort();
  }, [size, attempt]);
  const shuffle = () =>
    setLibrary((current) =>
      current && current !== "unavailable"
        ? { ...current, batch: sample(current.ids, size, current.batch) }
        : current,
    );
  const retry = () => {
    setLibrary(null);
    setAttempt((n) => n + 1);
  };
  return { library, shuffle, retry };
}
