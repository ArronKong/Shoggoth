import React, { useRef, useState } from "react";
import { SelectMenu } from "./SelectMenu";

const playbackRates = ["0.25", "0.5", "0.75", "1", "1.25", "1.5", "1.75", "2"].map((value) => ({
  value,
  label: `${value}×`,
}));

const initialPlayback = {
  time: 0,
  duration: 0,
  playing: false,
  muted: false,
  volume: 1,
  rate: "1",
  failed: false,
};

function formatTime(seconds: number): string {
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  const remainder = String(total % 60).padStart(2, "0");
  if (minutes < 60) return `${minutes}:${remainder}`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${remainder}`;
}

export function AudioPlayer({
  src,
  label,
  loop,
}: {
  src: string;
  label: string;
  loop: boolean;
}): React.JSX.Element {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playback, setPlayback] = useState(initialPlayback);

  function syncPlayback(audio: HTMLAudioElement) {
    setPlayback({
      time: audio.currentTime,
      duration: Number.isFinite(audio.duration) ? audio.duration : 0,
      playing: !audio.paused && !audio.ended,
      muted: audio.muted,
      volume: audio.volume,
      rate: String(audio.playbackRate),
      failed: Boolean(audio.error),
    });
  }

  const onMediaChange = (event: React.SyntheticEvent<HTMLAudioElement>) =>
    syncPlayback(event.currentTarget);

  function togglePlayback() {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) void audio.play().catch(() => syncPlayback(audio));
    else audio.pause();
  }

  function seek(time: number) {
    const audio = audioRef.current;
    if (!audio || playback.duration <= 0) return;
    audio.currentTime = time;
    syncPlayback(audio);
  }

  function changeVolume(volume: number) {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = volume;
    audio.muted = false;
    syncPlayback(audio);
  }

  const muted = playback.muted || playback.volume === 0;
  const position = Math.min(playback.time, playback.duration);
  const progress = playback.duration > 0 ? position / playback.duration : 0;
  const volume = playback.muted ? 0 : playback.volume;
  const time = formatTime(playback.time);
  const duration = playback.duration > 0 ? formatTime(playback.duration) : "–:––";

  return (
    <>
      {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: preserve baseline aria-hidden markup */}
      {/* biome-ignore lint/a11y/useMediaCaption: preserve baseline media element */}
      <audio
        ref={audioRef}
        src={src}
        loop={loop}
        preload="metadata"
        aria-hidden="true"
        onLoadedMetadata={onMediaChange}
        onDurationChange={onMediaChange}
        onTimeUpdate={onMediaChange}
        onPlay={onMediaChange}
        onPause={onMediaChange}
        onEnded={onMediaChange}
        onRateChange={onMediaChange}
        onVolumeChange={onMediaChange}
        onEmptied={onMediaChange}
        onError={onMediaChange}
      />
      {/* biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure */}
      <div className="spk-audio" role="group" aria-label={label}>
        <button
          type="button"
          className="spk-audio-icon"
          aria-label={playback.playing ? "暂停" : "播放"}
          disabled={playback.failed}
          onClick={togglePlayback}
        >
          <svg viewBox="0 0 20 20" width="17" height="17" fill="currentColor" aria-hidden="true">
            {playback.playing ? (
              <path d="M6 4.5h2.8v11H6zm5.2 0H14v11h-2.8z" />
            ) : (
              <path d="M7 4.5 15 10l-8 5.5z" />
            )}
          </svg>
        </button>
        <span className="spk-audio-time" aria-hidden="true">
          {time} / {duration}
        </span>
        <input
          type="range"
          className="spk-audio-range spk-audio-seek"
          aria-label="播放进度"
          aria-valuetext={`${time} / ${duration}`}
          min={0}
          max={playback.duration || 1}
          step="any"
          value={position}
          style={{ "--spk-audio-fill": `${progress * 100}%` } as React.CSSProperties}
          disabled={!playback.duration || playback.failed}
          onChange={(event) => seek(event.currentTarget.valueAsNumber)}
        />
        <div className="spk-audio-volume">
          <button
            type="button"
            className="spk-audio-icon"
            aria-label="静音"
            aria-pressed={playback.muted}
            disabled={playback.failed}
            onClick={() => {
              if (audioRef.current) audioRef.current.muted = !audioRef.current.muted;
            }}
          >
            <svg
              viewBox="0 0 20 20"
              width="17"
              height="17"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M3.5 8h2.8l3.5-3v10l-3.5-3H3.5z" />
              {muted ? (
                <path d="m13 8 4 4m0-4-4 4" />
              ) : (
                <path d="M12.8 7.3a3.8 3.8 0 0 1 0 5.4m2-7.4a6.6 6.6 0 0 1 0 9.4" />
              )}
            </svg>
          </button>
          <div className="spk-audio-volume-panel">
            <input
              type="range"
              className="spk-audio-range"
              aria-label="音量"
              min={0}
              max={1}
              step={0.05}
              value={volume}
              disabled={playback.failed}
              style={{ "--spk-audio-fill": `${volume * 100}%` } as React.CSSProperties}
              onChange={(event) => changeVolume(event.currentTarget.valueAsNumber)}
            />
          </div>
        </div>
        <SelectMenu
          compact
          label="播放速度"
          options={playbackRates}
          value={playback.rate}
          disabled={playback.failed}
          onChange={(rate) => {
            if (audioRef.current) audioRef.current.playbackRate = Number(rate);
          }}
        />
      </div>
      {playback.failed ? (
        <div className="spk-audio-error" role="status">
          音频无法播放
        </div>
      ) : null}
    </>
  );
}
