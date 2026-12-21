import type { ReactNode } from "react";
import { ChatBubbleGlyph } from "../../src/components/ChatBubbleGlyph";

const paths = {
  plus: "M12 4v16M4 12h16",
  left: "M14.5 5 7.5 12l7 7",
  right: "m9.5 5 7 7-7 7",
  down: "m5 9 7 7 7-7",
  back: "M20 12H4m7-7-7 7 7 7",
  moon: "M20.6 14.4A9 9 0 0 1 9.6 3.3 9 9 0 1 0 20.6 14.4Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 2v2m0 16v2m10-10h-2M4 12H2m17-7-1.4 1.4M6.4 17.6 5 19m14 0-1.4-1.4M6.4 6.4 5 5",
  more: "M4.8 12h.1m7.05 0h.1m7.05 0h.1",
  check: "m4.5 12 5 5 10-11",
  no: "m6 6 12 12M18 6 6 18",
  history: "M3 11a9 9 0 1 1 2 7M2 5v6h6m4-4v5l3.5 2",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-5v5l3 2",
  cal: "M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM3 10h18M8 3v4m8-4v4",
  filter:
    "M3 7h4m5 0h9M3 17h9m5 0h4M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Zm5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z",
  lock: "M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Zm1 0V7a5 5 0 0 1 10 0v3m-5 4v3",
  person: "M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21a8 7 0 0 1 16 0",
  flag: "M5 21V4c5-4 10 4 15 0v10c-5 4-10-4-15 0",
  arrow: "M4 12h16m-7-7 7 7-7 7",
  pause: "M8 5v14M16 5v14",
  play: "M6 4v16l13-8Z",
  branch: "M6 3v13q0 2 2 2h4M6 7h6m0-2h8v4h-8zm0 11h8v4h-8z",
  note: "M6 3h9l5 5v11q0 2-2 2H6q-2 0-2-2V5q0-2 2-2Zm8 0v6h6M8 12h7m-7 4h5",
  edit: "m4 15 12-12 5 5L9 20l-6 1Zm9-9 5 5",
  target: "M20 12a8 8 0 1 1-8-8m4 8a4 4 0 1 1-4-4m0 4L22 2m-5 1v4h4",
};

export function Icon({ name, size = 16 }: { name: keyof typeof paths | "chat"; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "more" ? 3.3 : name === "check" ? 2.4 : 1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {name === "chat" ? <ChatBubbleGlyph /> : <path d={paths[name]} />}
    </svg>
  );
}

// Small two-colour illustrations identify goals even after the list reorders.
const marks = {
  health: (
    <>
      <path fill="#99dbad" d="M21 36C8 35 5 23 5 14c13 0 19 8 16 22Z" />
      <path fill="#68be8d" d="M20 32Q15 9 36 4q4 24-16 28Z" />
      <path d="M20 38q1-14 11-25M12 23l8 11" />
      <circle cx="10" cy="7" r="4" fill="#ffdd64" />
    </>
  ),
  product: (
    <>
      <path d="M6 14 21 6l15 8v16l-15 8-15-8Z" fill="#91baff" />
      <path d="M6 14 21 6l15 8-15 8Z" fill="#dce9ff" />
      <path d="m21 22 15-8v16l-15 8Z" fill="#6999f6" />
      <path d="m14 10 14 8v6l3-2v-6L17 8Z" fill="#fff4ce" />
    </>
  ),
  reading: (
    <>
      <path d="M5 9C10 8 16 9 21 12c5-3 11-4 16-3v25q-8-2-16 2-8-4-16-2Z" fill="#fd9465" />
      <path d="M8 5q7 0 13 5 6-5 13-5v24q-7 0-13 5-6-5-13-5Z" fill="#ffdaad" />
      <path d="M21 10v24M12 13l5 2m-5 3 5 2m8-5 5-2m-5 7 5-2" />
    </>
  ),
  code: (
    <>
      <rect x="4" y="7" width="34" height="28" rx="6" fill="#c7b7ff" />
      <path d="M4 15h34M10 11h.2m4 0h.2M15 21l-4 4 4 4m12-8 4 4-4 4m-4-10-4 12" />
    </>
  ),
  research: (
    <>
      <path d="M8 32h26M15 26 9 36m17-10 6 10" />
      <path d="m7 27-3-8 18-8 6 13Z" fill="#b2e6e3" />
      <path d="M19 10 31 4l7 18-13 5Z" fill="#60c3c3" />
      <path d="m8 17 4 9m14-19 6 17Z" />
    </>
  ),
  writing: (
    <>
      <path fill="#ffe584" d="m6 27 21-22q2-2 5 1l4 4q2 2 0 4L15 35 4 38Z" />
      <path d="m6 27 9 8m-5-4 21-21M24 8l9 9" />
      <path fill="#262526" d="m4 38 1-5 4 4Z" />
      <path d="M22 35h15" />
    </>
  ),
  flag: (
    <>
      <path d="M8 38V5" />
      <path d="M8 6c10-7 18 9 28 2v17c-10 7-18-9-28-2Z" fill="#ffdb57" />
    </>
  ),
} satisfies Record<string, ReactNode>;
export type Mark = keyof typeof marks;
export function Stamp({ name }: { name: Mark }) {
  return (
    <svg
      className="stamp"
      viewBox="0 0 42 42"
      fill="none"
      stroke="#282925"
      strokeWidth="1.6"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      {marks[name]}
    </svg>
  );
}

export function Landscape() {
  return (
    <svg className="landscape" viewBox="0 0 460 152" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="sky" x2="0" y2="1">
          <stop stopColor="#cbe7f0" />
          <stop offset=".76" stopColor="#f8f8e7" />
        </linearGradient>
        <linearGradient id="fade">
          <stop stopColor="white" stopOpacity="0" />
          <stop offset=".42" stopColor="white" />
        </linearGradient>
        <mask id="slope">
          <rect width="460" height="152" fill="url(#fade)" />
        </mask>
        <pattern
          id="ink"
          width="4"
          height="4"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(35)"
        >
          <path d="M1 0v4" stroke="#244c43" strokeWidth=".8" opacity=".25" />
        </pattern>
        <path id="fir" d="m0 0-3 8 2-1-4 8 3-1-5 9 6-1v4h2v-4l5 1-4-9 3 1-4-8 2 1Z" />
      </defs>
      <g mask="url(#slope)">
        <path fill="url(#sky)" d="M0 0h460v152H0z" />
        <circle cx="225" cy="63" r="36" fill="#ffdc63" />
        <g fill="#fff" opacity=".85">
          <path d="M85 54q5-6 20-5 10-16 30-7 13-22 35 1 18-3 22 7l29 4Z" />
          <path d="M333 38q12-4 23-4 5-11 18-8 16-19 30 3 13-4 26 8Z" />
        </g>
        <path
          d="m40 113 105-43 26 8 24-9 38 14 39-19 57 25 64-22 23 6 44-17v96H40Z"
          fill="#abcfc9"
        />
        <path
          d="m55 115 120-25 18 4 45-11 26-17 47-21 33 16 14 11 40 7 62 26v47H55Z"
          fill="#739e92"
        />
        <path d="m311 45 33 16 14 11 40 7 62 26v47H260l45-54-18 2 24-32-10-4Z" fill="#497c70" />
        <path d="m311 45-10 19 10 4-24 32 18-2-45 54h188l-56-64-37-9-13-14Z" fill="url(#ink)" />
        <path
          d="m244 80 20-14 47-21 33 16 15 12-25-7 7 8-22-11-7 8-8-8-18 12 5-10-26 13 5-8Z"
          fill="#f7faf2"
        />
        <path d="M0 131q100-21 166-33 31-5 70 7 51 12 94 1 45-10 79-1l51 8v39H0Z" fill="#b1c888" />
        <path d="M0 119q80-23 167 4 40 13 80 6 64-14 108-24 57-12 105-29v76H0Z" fill="#729f70" />
        <path
          d="M309 48c-5 13-32 10-25 19s23 7-10 20c-20 8-45 13-15 19 51 11 104 5 73 20-21 10-113 15-141 26h-61c60-25 234-26 180-34-34-5-113-8-59-26 72-24 9-15 32-31 9-6 20-5 26-13Z"
          fill="#ffefac"
        />
        <path d="M94 107q36 1 90 20l37 12-63 13H0v-41Z" fill="#4c8365" />
        <path d="M269 152q106-32 191-39v39Z" fill="#386b55" />
        {[
          [412, 80, 2.6],
          [383, 94, 1.5],
          [399, 91, 2.1],
          [436, 71, 3.4],
          [365, 101, 1.2],
          [155, 92, 1.7],
          [138, 101, 1.4],
          [179, 111, 0.8],
          [113, 104, 1],
          [345, 110, 0.75],
          [450, 97, 2],
        ].map(([x, y, s]) => (
          <use key={x} href="#fir" transform={`translate(${x} ${y}) scale(${s})`} fill="#295b48" />
        ))}
        <g stroke="#2d4940" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.55">
          <path d="M310 46V14" />
          <path d="M310 15c8-5 15 6 25 1l-4 7 4 6c-12 5-16-6-25-1Z" fill="#ffda3f" />
          <path d="M179 26q5-2 9 4 2-6 9-7m4 14q5-2 7 2 3-4 8-4m40-10q4-2 6 2 3-4 8-4" />
        </g>
      </g>
    </svg>
  );
}
