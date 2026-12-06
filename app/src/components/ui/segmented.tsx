// Two or three choices side by side, one chosen: shadcn/ui's tabs list, whose chosen tab is a drop
// of liquid (liquid-gooey's move effect) that stretches across to the new choice and settles. It is
// the one liquid thing in the app, and it is in every segmented control, so it reads as how a
// choice moves rather than as decoration. With reduced motion the tab is a plain one.

import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Liquid } from "liquid-gooey";
import { useTheme } from "../../lib/theme";
import { useReducedMotion } from "../../lib/useReducedMotion";
import { cn } from "./cn";
import { Tip } from "./tooltip";

export interface SegmentedOption<T extends string> {
  value: T;
  /** What the segment shows: a word, or an icon with `name` for its accessible name. */
  label: ReactNode;
  name?: string;
  /** A tooltip, and a shortcut to show in it. */
  tip?: string;
  shortcut?: string;
}

const MOVE = { springiness: 0.55, wobble: 0.35, stretch: 0.5, trail: 0.3 };

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  size = "default",
  className,
}: {
  value: T;
  options: SegmentedOption<T>[];
  onChange: (value: T) => void;
  /** What is being chosen, for screen readers. */
  label: string;
  size?: "default" | "sm";
  className?: string;
}) {
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const [thumb, setThumb] = useState({ x: 0, w: 0 });
  const reduced = useReducedMotion();
  const dark = useTheme() === "dark";
  const chosen = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );

  // The tab sits under the chosen segment, measured, so segments can be as wide as their words.
  useLayoutEffect(() => {
    const measure = () => {
      const el = items.current[chosen];
      if (el) setThumb((t) => (t.x === el.offsetLeft && t.w === el.offsetWidth ? t : { x: el.offsetLeft, w: el.offsetWidth }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    items.current.forEach((el) => el && observer.observe(el));
    return () => observer.disconnect();
  }, [chosen, options.length]);

  // Arrow keys move the choice, as in any group of radio buttons.
  const onKeyDown = (e: KeyboardEvent) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (chosen + step + options.length) % options.length;
    onChange(options[next].value);
    items.current[next]?.focus();
  };

  const segments = options.map((option, i) => {
    const on = i === chosen;
    const button = (
      <button
        key={option.value}
        ref={(el) => {
          items.current[i] = el;
        }}
        type="button"
        role="radio"
        aria-checked={on}
        aria-label={option.name}
        tabIndex={on ? 0 : -1}
        data-state={on ? "active" : "inactive"}
        className="ui-segmented__item"
        onClick={() => !on && onChange(option.value)}
      >
        {option.label}
      </button>
    );
    return option.tip ? (
      <Tip key={option.value} content={option.tip} shortcut={option.shortcut}>
        {button}
      </Tip>
    ) : (
      button
    );
  });

  const tab = <div className="ui-segmented__thumb" aria-hidden="true" style={{ width: thumb.w, transform: `translateX(${thumb.x}px)` }} />;

  return (
    <div role="radiogroup" aria-label={label} data-slot="segmented" data-size={size} className={cn("ui-segmented", className)} onKeyDown={onKeyDown}>
      {reduced ? (
        <div className="ui-segmented__track is-plain">
          {tab}
          {segments}
        </div>
      ) : (
        <Liquid
          className="ui-segmented__track"
          fill="var(--segmented-thumb)"
          blur={3}
          contrast={20}
          filterPadding={8}
          shadow={dark ? "inset 0 0 0 1px rgba(255, 255, 255, 0.1)" : "0 1px 2px rgba(0, 0, 0, 0.1), 0 1px 1px rgba(0, 0, 0, 0.04)"}
        >
          <Liquid.Item effect="move" move={MOVE}>
            {tab}
          </Liquid.Item>
          {segments}
        </Liquid>
      )}
    </div>
  );
}
