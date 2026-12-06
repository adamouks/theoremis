// A drawing (lib/drawing.ts) as an image: nothing in it runs and nothing outside it loads. One
// still arriving in a reply shows as "Drawing…"; one that can't be shown says why, above its
// code, so nothing the collaborator wrote is lost.

import { createContext, useContext, useMemo, useState } from "react";
import { checkDrawing, drawingUrl, isComplete, prepareDrawing } from "../lib/drawing";
import { Check, Copy } from "./Icons";

/** Whether the text around is still being written, as a reply is while it streams. */
export const LiveContext = createContext(false);

export function DrawingFence({ code }: { code: string }) {
  const live = useContext(LiveContext);
  const drawing = useMemo(() => {
    const prepared = prepareDrawing(code);
    return prepared && parses(prepared.svg) ? prepared : null;
  }, [code]);
  const [failed, setFailed] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  if (!drawing && live && !isComplete(code)) {
    return (
      <div className="drawing drawing--pending">
        <span className="spinner" aria-hidden="true" />
        <span role="status">Drawing…</span>
      </div>
    );
  }
  if (!drawing || failed === drawing.svg) return <DrawingError code={code} />;

  return (
    <figure className="drawing">
      <div className="drawing__paper">
        <img
          src={drawingUrl(drawing)}
          width={drawing.width}
          height={drawing.height}
          alt={drawing.title ?? "A drawing"}
          draggable={false}
          onError={() => setFailed(drawing.svg)}
        />
        <button
          type="button"
          className="drawing__copy"
          onClick={async () => {
            await navigator.clipboard.writeText(code.trim());
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check /> : <Copy />}
          {copied ? "Copied" : "Copy SVG"}
        </button>
      </div>
    </figure>
  );
}

/**
 * Whether the webview's own XML parser reads the drawing, as its image will have to. Without a
 * parser (in tests) it's taken to.
 */
function parses(svg: string): boolean {
  if (typeof DOMParser === "undefined") return true;
  return new DOMParser().parseFromString(svg, "image/svg+xml").getElementsByTagName("parsererror").length === 0;
}

/** Why a drawing can't be shown, and its code. */
function DrawingError({ code }: { code: string }) {
  const first = checkDrawing(code).problems[0];
  const reason = !isComplete(code) ? "Its SVG stops before </svg>." : first ? `Line ${first.line}: ${first.message}` : "Its SVG has an error.";
  return (
    <div className="drawing drawing--failed">
      <p className="drawing__error">This drawing couldn’t be shown. {reason}</p>
      <pre className="drawing__code" tabIndex={0}>
        {code}
      </pre>
    </div>
  );
}

/**
 * A drawing as a PNG, three times the size it's shown at, on white: for LaTeX, which can't
 * include SVG. Null when it can't be drawn.
 */
export async function drawingPicture(code: string): Promise<string | null> {
  const drawing = prepareDrawing(code);
  if (!drawing) return null;
  try {
    const image = new Image();
    image.src = drawingUrl(drawing);
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = drawing.width * 3;
    canvas.height = drawing.height * 3;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}
