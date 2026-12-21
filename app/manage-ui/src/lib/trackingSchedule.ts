import type { TrackingScheduleTime } from "../types";

export function formatTrackingSchedule(value: TrackingScheduleTime, language: string): string {
  if ("localTime" in value) return `${value.localTime} · ${value.timeZone}`;
  return new Intl.DateTimeFormat(language, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: value.timeZone,
    timeZoneName: "short",
  }).format(value.at);
}
