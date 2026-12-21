import type { CSSProperties } from "react";
import "./ScrollBlur.css";

// Mask each filter independently. A mask on the whole stack would isolate its backdrop.
const layers = [0.65, 1.1, 1.9, 3.3, 5.5, 9].map((radius, index) => (
  <span
    key={radius}
    style={
      {
        "--blur-radius": `${radius}px`,
        "--blur-from": `${index * 15}%`,
        "--blur-to": `${index * 15 + 25}%`,
      } as CSSProperties
    }
  />
));

/** A sibling of the scroll viewport, outside the moving content. */
export default function ScrollBlur({ className }: { className: string }) {
  return (
    <div aria-hidden="true" className={`scroll-blur ${className}`}>
      <span>{layers}</span>
      <span>{layers}</span>
    </div>
  );
}
