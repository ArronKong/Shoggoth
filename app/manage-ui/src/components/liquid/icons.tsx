import { IconCheck, IconChevronDown, IconPlus } from "../ActionIcons";
const paths = {
  expand: "M14 4h6v6m0-6-6.5 6.5M10 20H4v-6m0 6 6.5-6.5",
  file: "M13 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9zm0 0v6h6M9 13h6m-6 4h4",
  image:
    "M6 3.5h12A2.5 2.5 0 0 1 20.5 6v12a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 18V6A2.5 2.5 0 0 1 6 3.5zM4 17l4.5-4.5 3 3 4-4 5 5M10.2 8.7a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0",
  link: "M10 13.8a4.6 4.6 0 0 0 6.4.15l3.3-3.3a4.55 4.55 0 0 0-6.45-6.45l-1.9 1.9m2.65 4.1a4.6 4.6 0 0 0-6.4-.15l-3.3 3.3a4.55 4.55 0 0 0 6.45 6.45l1.9-1.9",
  audio: "M3 9h4l5-4v14l-5-4H3zM16 8.8a5 5 0 0 1 0 6.4m2.8-9.25a9 9 0 0 1 0 12.1",
  mute: "M3 9h4l5-4v14l-5-4H3zM16 10l5 5m0-5-5 5",
  play: "M7 4.8a.8.8 0 0 1 1.24-.68l11.15 7.2a.81.81 0 0 1 0 1.36l-11.15 7.2a.8.8 0 0 1-1.24-.68z",
  pause:
    "M6 5.6a.6.6 0 0 1 .6-.6h2.6a.6.6 0 0 1 .6.6v12.8a.6.6 0 0 1-.6.6H6.6a.6.6 0 0 1-.6-.6zM14.2 5.6a.6.6 0 0 1 .6-.6h2.6a.6.6 0 0 1 .6.6v12.8a.6.6 0 0 1-.6.6h-2.6a.6.6 0 0 1-.6-.6z",
  speed: "M4.2 18a9 9 0 1 1 15.6 0zM12 14l4.2-6M12 6v.9M6 12h.9M8 8l.6.6M17.5 12h.7",
  drag: "M9 5l3-3 3 3m-3-3v20m-3-3 3 3 3-3M5 9l-3 3 3 3m-3-3h20m-3-3 3 3-3 3",
  magic: "M10 3l2.25 6.75L19 12l-6.75 2.25L10 21l-2.25-6.75L1 12l6.75-2.25zM19 2v5m-2.5-2.5h5",
};
export function Icon({
  name,
  size = 18,
}: {
  name: keyof typeof paths | "plus" | "check" | "down";
  size?: number;
}) {
  if (name === "plus") return <IconPlus size={size} />;
  if (name === "check") return <IconCheck size={size} />;
  if (name === "down") return <IconChevronDown size={size} />;
  const solid = name === "play" || name === "pause";
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={solid ? "currentColor" : "none"}
      stroke={solid ? "none" : "currentColor"}
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
