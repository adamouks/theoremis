import type { SVGProps } from "react";
import type { Status } from "../lib/types";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

// Line icons drawn on 12/14px grids with 1.3px strokes.
function Icon({ size = 14, viewBox = "0 0 14 14", strokeWidth = 1.3, children, ...props }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={viewBox}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

export const ChevronDown = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" {...p}>
    <path d="M3 4.5 6 7.5l3-3" />
  </Icon>
);

export const ChevronRight = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" {...p}>
    <path d="M4.5 3 7.5 6l-3 3" />
  </Icon>
);

export const ChevronLeft = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" {...p}>
    <path d="M7.5 3 4.5 6l3 3" />
  </Icon>
);

export const UpDown = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" {...p}>
    <path d="M3.5 4.75 6 2.25l2.5 2.5M3.5 7.25 6 9.75l2.5-2.5" />
  </Icon>
);

export const Search = (p: IconProps) => (
  <Icon size={13} {...p}>
    <circle cx="6" cy="6" r="4.25" />
    <path d="M9.25 9.25 12.5 12.5" />
  </Icon>
);

export const Plus = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" {...p}>
    <path d="M6 2.5v7M2.5 6h7" />
  </Icon>
);

/** A page with an arrow into it: importing a file. */
export const ImportFile = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" {...p}>
    <path d="M7 1.75H3.25a.75.75 0 0 0-.75.75v7a.75.75 0 0 0 .75.75h5.5a.75.75 0 0 0 .75-.75V4.25L7 1.75Z" />
    <path d="M6 5v3.25M4.75 7 6 8.25 7.25 7" />
  </Icon>
);

/** A page of text: a file read as text. */
export const FileText = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" {...p}>
    <path d="M7 1.75H3.25a.75.75 0 0 0-.75.75v7a.75.75 0 0 0 .75.75h5.5a.75.75 0 0 0 .75-.75V4.25L7 1.75Z" />
    <path d="M4.5 6h3M4.5 8h2" />
  </Icon>
);

/** A picture: a frame with a hill and a sun. */
export const Picture = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" {...p}>
    <rect x="1.75" y="2.5" width="8.5" height="7" rx="0.9" />
    <path d="m2.25 8.5 2.5-2.5 1.75 1.75 1.25-1.25 2 2" />
    <circle cx="7.75" cy="4.75" r="0.75" />
  </Icon>
);

/** A small chart: axes and a curve, for graphs. */
export const GraphIcon = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" {...p}>
    <path d="M2 1.75v8.5h8.25" />
    <path d="M3.25 8.5c1.5-.25 2-5.75 3.5-5.75S8.5 6 10 5.5" />
  </Icon>
);

/** A paper clip: attaching files. */
export const Paperclip = (p: IconProps) => (
  <Icon {...p}>
    <path d="M11.5 6.6 7.15 10.95a2.75 2.75 0 0 1-3.9-3.9l4.6-4.6a1.85 1.85 0 0 1 2.6 2.6L6.1 9.4a.9.9 0 0 1-1.3-1.3l4.1-4.1" />
  </Icon>
);

/** A dial: how hard the model thinks. */
export const Gauge = (p: IconProps) => (
  <Icon size={13} {...p}>
    <path d="M2.4 10a4.75 4.75 0 1 1 9.2 0" />
    <path d="M7 8.6 9.2 5.6" />
  </Icon>
);

export const Play = (p: IconProps) => (
  <svg width={p.size ?? 8} height={p.size ?? 8} viewBox="0 0 8 8" aria-hidden="true">
    <path d="M2 1.2v5.6a.4.4 0 0 0 .6.35l4.6-2.8a.4.4 0 0 0 0-.7L2.6.85A.4.4 0 0 0 2 1.2Z" fill="currentColor" />
  </svg>
);

export const Pause = (p: IconProps) => (
  <svg width={p.size ?? 8} height={p.size ?? 8} viewBox="0 0 8 8" aria-hidden="true">
    <rect x="1.5" y="1" width="1.8" height="6" rx="0.5" fill="currentColor" />
    <rect x="4.7" y="1" width="1.8" height="6" rx="0.5" fill="currentColor" />
  </svg>
);

export const Minus = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" {...p}>
    <path d="M2.5 6h7" />
  </Icon>
);

/** Four corners: back to the whole picture. */
export const Fit = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" {...p}>
    <path d="M2 4.5V2.75A.75.75 0 0 1 2.75 2H4.5M7.5 2h1.75a.75.75 0 0 1 .75.75V4.5M10 7.5v1.75a.75.75 0 0 1-.75.75H7.5M4.5 10H2.75A.75.75 0 0 1 2 9.25V7.5" />
  </Icon>
);

/** Two arrows apart: open larger. */
export const Expand = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" {...p}>
    <path d="M7 2h3v3M10 2 6.75 5.25M5 10H2V7M2 10l3.25-3.25" />
  </Icon>
);

/** An orbit around an axis: turning a 3D view. */
export const Orbit = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" {...p}>
    <ellipse cx="6" cy="6" rx="4.5" ry="2.25" />
    <path d="M6 1.5v9M9.1 3.1l1.05.7-.85 1" />
  </Icon>
);

export const PlusLarge = (p: IconProps) => (
  <Icon {...p}>
    <path d="M7 3v8M3 7h8" />
  </Icon>
);

export const Focus = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2 5V2h3M9 2h3v3M12 9v3H9M5 12H2V9" />
  </Icon>
);

export const ExitFocus = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 2v3H2M12 5H9V2M9 12V9h3M2 9h3v3" />
  </Icon>
);

export const More = (p: IconProps) => (
  <svg width={p.size ?? 14} height={p.size ?? 14} viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
    <circle cx="3" cy="7" r="1.1" />
    <circle cx="7" cy="7" r="1.1" />
    <circle cx="11" cy="7" r="1.1" />
  </svg>
);

export const History = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="7" cy="7" r="5" />
    <path d="M7 4.5V7l1.75 1.25" />
  </Icon>
);

export const PanelRight = (p: IconProps) => (
  <Icon {...p}>
    <rect x="1.75" y="2.5" width="10.5" height="9" rx="1.5" />
    <path d="M8.5 2.5v9" />
  </Icon>
);

export const Close = (p: IconProps) => (
  <Icon size={10} viewBox="0 0 10 10" strokeWidth={1.4} {...p}>
    <path d="M2.5 2.5l5 5M7.5 2.5l-5 5" />
  </Icon>
);

export const ArrowUp = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" strokeWidth={1.6} {...p}>
    <path d="M6 10V2.5M2.75 5.5 6 2.25 9.25 5.5" />
  </Icon>
);

export const ArrowDown = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" strokeWidth={1.6} {...p}>
    <path d="M6 2v7.5M2.75 6.5 6 9.75 9.25 6.5" />
  </Icon>
);

export const StopSquare = (p: IconProps) => (
  <svg width={p.size ?? 10} height={p.size ?? 10} viewBox="0 0 10 10" aria-hidden="true">
    <rect x="1.5" y="1.5" width="7" height="7" rx="1.2" fill="currentColor" />
  </svg>
);

export const Compare = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" strokeWidth={1.2} {...p}>
    <rect x="1.5" y="2" width="9" height="8" rx="1.25" />
    <path d="M1.5 6h9" />
  </Icon>
);

/** Settings: a cog with eight teeth, so it can't be taken for the sun. */
export const Gear = (p: IconProps) => (
  <Icon strokeWidth={1.15} {...p}>
    <path d="M5.14 2.85L5.08 1.21L8.92 1.21L8.86 2.85A4.55 4.55 0 0 1 8.63 2.75L9.74 1.55L12.45 4.26L11.25 5.37A4.55 4.55 0 0 1 11.15 5.14L12.79 5.08L12.79 8.92L11.15 8.86A4.55 4.55 0 0 1 11.25 8.63L12.45 9.74L9.74 12.45L8.63 11.25A4.55 4.55 0 0 1 8.86 11.15L8.92 12.79L5.08 12.79L5.14 11.15A4.55 4.55 0 0 1 5.37 11.25L4.26 12.45L1.55 9.74L2.75 8.63A4.55 4.55 0 0 1 2.85 8.86L1.21 8.92L1.21 5.08L2.85 5.14A4.55 4.55 0 0 1 2.75 5.37L1.55 4.26L4.26 1.55L5.37 2.75A4.55 4.55 0 0 1 5.14 2.85Z" />
    <circle cx="7" cy="7" r="1.85" />
  </Icon>
);

/** The light appearance. */
export const Sun = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="7" cy="7" r="2.5" />
    <path d="M7 1.5v1.1M7 11.4v1.1M1.5 7h1.1M11.4 7h1.1M3.1 3.1l.8.8M10.1 10.1l.8.8M3.1 10.9l.8-.8M10.1 3.9l.8-.8" />
  </Icon>
);

/** The dark appearance. */
export const Moon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M11.9 8.6A5 5 0 0 1 5.4 2.1a5 5 0 1 0 6.5 6.5Z" />
  </Icon>
);

/** The system's appearance: a screen. */
export const Monitor = (p: IconProps) => (
  <Icon {...p}>
    <rect x="1.75" y="2.25" width="10.5" height="7.5" rx="1.25" />
    <path d="M5 12h4M7 9.75V12" />
  </Icon>
);

export const Trash = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" {...p}>
    <path d="M2.5 3.5h7M5 5.5v3M7 5.5v3M3.25 3.5l.5 6a1 1 0 0 0 1 .9h2.5a1 1 0 0 0 1-.9l.5-6M4.75 3.5V2h2.5v1.5" />
  </Icon>
);

export const Copy = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" {...p}>
    <rect x="4" y="4" width="6.25" height="6.25" rx="1.25" />
    <path d="M8 4V2.75A1 1 0 0 0 7 1.75H2.75a1 1 0 0 0-1 1V7a1 1 0 0 0 1 1H4" />
  </Icon>
);

export const Check = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" strokeWidth={1.5} {...p}>
    <path d="M2.5 6.25 5 8.75l4.5-5" />
  </Icon>
);

export const Retry = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" {...p}>
    <path d="M10 6a4 4 0 1 1-1.2-2.85M10 2v2.5H7.5" />
  </Icon>
);

export const ArrowUpRight = (p: IconProps) => (
  <Icon size={12} viewBox="0 0 12 12" {...p}>
    <path d="M4 8 8.5 3.5M4.5 3.5h4v4" />
  </Icon>
);

/** The status marks: ○ open, ⊙ tested, ◐ draft, □ adopted, ● proved, ■ verified. */
export function StatusGlyph({ status, size = 7, suggested = false }: { status?: Status; size?: number; suggested?: boolean }) {
  const kind = suggested ? "suggested" : (status ?? "open");
  return <span className={`status-glyph status-glyph--${kind}`} style={{ width: size, height: size }} aria-hidden="true" />;
}

/** The OpenAI mark, for ChatGPT models. */
export function OpenAILogo({ size = 13 }: { size?: number }) {
  return <img src="/logos/openai.svg" alt="" width={size} height={size} className="provider-logo" />;
}

/** Ollama's logo, for local Ollama models. */
export function OllamaMark({ size = 13 }: { size?: number }) {
  return <img src="/logos/ollama.svg" alt="" width={size} height={size} className="provider-logo" />;
}
