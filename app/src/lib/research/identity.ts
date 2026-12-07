// Each role's permanent face: one of seven shapes in one of six colours, the same whatever the
// conversation, model, recruitment order or specialization. Instances of a role share it and are
// told apart by name. The faces are bot-avatars' plush bodies: circle, square, triangle and
// hexagon are the library's own; pentagon, diamond and trapezoid are outlines drawn here the way
// the library draws its own (rounded polygons with circular fillets) and given to it as `path`.
// The library makes them as it makes its own: the same fabric, eyes and motions (blinking,
// looking about, following the pointer, hopping and spinning, dozing). Each outline is solid
// round where the face sits, so its eyes always show (registry.test.ts holds this).
//
// The face only represents a role. Nothing about recruitment or responsibility depends on it.

import type { BotAvatarType } from "bot-avatars";
import { ROLE_IDS, type RoleId } from "./roles";

export type Shape = "circle" | "square" | "triangle" | "pentagon" | "hexagon" | "diamond" | "trapezoid";
export type Hue = "blue" | "violet" | "red" | "gold" | "green" | "cyan";

export const SHAPES: readonly Shape[] = ["circle", "square", "triangle", "pentagon", "hexagon", "diamond", "trapezoid"];
export const HUES: readonly Hue[] = ["blue", "violet", "red", "gold", "green", "cyan"];

export const HUE_COLORS: Record<Hue, string> = {
  blue: "#3F74D8",
  violet: "#9862D8",
  red: "#D95454",
  gold: "#E2B13C",
  green: "#58B568",
  cyan: "#1FB2C2",
};

/** Who wears which face: a row per shape, a column per colour in `HUES` order. */
const MATRIX: Record<Shape, readonly [RoleId, RoleId, RoleId, RoleId, RoleId, RoleId]> = {
  circle: ["generalist", "chair", "strategist", "research-director", "synthesizer", "methodologist"],
  square: ["prover", "conjecturer", "lemma-builder", "generalizer", "definition-builder", "simplifier"],
  triangle: ["independent-replicator", "chief-skeptic", "skeptic", "counterexample-hunter", "assumption-auditor", "boundary-analyst"],
  pentagon: ["editor", "adjudicator", "proof-auditor", "illustrator", "referee", "expositor"],
  hexagon: ["formalizer", "chief-verifier", "proof-repairer", "axiom-auditor", "statement-auditor", "mathlib-researcher"],
  diamond: ["literature-researcher", "domain-specialist", "novelty-assessor", "open-problem-analyst", "citation-auditor", "analogy-finder"],
  trapezoid: ["numerical-analyst", "symbolic-mathematician", "error-analyst", "algorithm-designer", "optimization-specialist", "experimental-mathematician"],
};

export interface Identity {
  role: RoleId;
  shape: Shape;
  hue: Hue;
  color: string;
}

export const IDENTITIES: Readonly<Record<RoleId, Identity>> = (() => {
  const out = {} as Record<RoleId, Identity>;
  for (const shape of SHAPES) {
    MATRIX[shape].forEach((role, column) => {
      const hue = HUES[column];
      out[role] = { role, shape, hue, color: HUE_COLORS[hue] };
    });
  }
  for (const id of ROLE_IDS) if (!out[id]) throw new Error(`No face for the ${id} role`);
  return out;
})();

export function identityOf(role: RoleId): Identity {
  return IDENTITIES[role];
}

// ---------------------------------------------------------------------------
// Outlines, in bot-avatars' 100 × 100 body box centred on (50, 50).

type Point = readonly [number, number];

const round2 = (n: number) => Math.round(n * 100) / 100;
const at = (p: Point) => `${round2(p[0])} ${round2(p[1])}`;

/**
 * A polygon with every corner replaced by a circular fillet of radius `radius`, as SVG path data.
 * The points go round clockwise on screen. A fillet too large for its edges is shrunk so
 * neighbouring fillets never overlap.
 */
export function roundedPolygon(points: readonly Point[], radius: number): string {
  const n = points.length;
  const corners = points.map((v, i) => {
    const p = points[(i - 1 + n) % n];
    const q = points[(i + 1) % n];
    const toP: Point = [p[0] - v[0], p[1] - v[1]];
    const toQ: Point = [q[0] - v[0], q[1] - v[1]];
    const lp = Math.hypot(toP[0], toP[1]);
    const lq = Math.hypot(toQ[0], toQ[1]);
    const cos = (toP[0] * toQ[0] + toP[1] * toQ[1]) / (lp * lq);
    const half = Math.acos(Math.max(-1, Math.min(1, cos))) / 2;
    let t = radius / Math.tan(half);
    let r = radius;
    const room = Math.min(lp, lq) / 2 - 0.01;
    if (t > room) {
      t = room;
      r = t * Math.tan(half);
    }
    const from: Point = [v[0] + (toP[0] / lp) * t, v[1] + (toP[1] / lp) * t];
    const to: Point = [v[0] + (toQ[0] / lq) * t, v[1] + (toQ[1] / lq) * t];
    // Clockwise on screen (y down) when the turn from the incoming edge to the outgoing one is.
    const turn = (v[0] - p[0]) * (q[1] - v[1]) - (v[1] - p[1]) * (q[0] - v[0]);
    return { from, to, r, sweep: turn > 0 ? 1 : 0 };
  });
  let d = `M${at(corners[0].from)}`;
  corners.forEach((c, i) => {
    d += `A${round2(c.r)} ${round2(c.r)} 0 0 ${c.sweep} ${at(c.to)}`;
    d += `L${at(corners[(i + 1) % n].from)}`;
  });
  return `${d}Z`;
}

/** A regular polygon's corners, the first straight up, going round clockwise. */
function regular(sides: number, radius: number, centre: Point): Point[] {
  return Array.from({ length: sides }, (_, k) => {
    const angle = -Math.PI / 2 + (k * 2 * Math.PI) / sides;
    return [centre[0] + radius * Math.cos(angle), centre[1] + radius * Math.sin(angle)] as const;
  });
}

type CustomShape = "pentagon" | "diamond" | "trapezoid";

/**
 * The three shapes the library lacks, as convex polygons and the radius their corners are
 * rounded to. Each spans about what its own shapes do (8 to 92 or so) so they read the same size
 * beside them, and is solid round the face, which sits at (50, 50).
 */
export const CUSTOM_POLYGONS: Readonly<Record<CustomShape, { points: readonly Point[]; radius: number }>> = {
  /** Point up, its centre a little low so it looks centred. */
  pentagon: { points: regular(5, 46, [50, 53]), radius: 9 },
  /** Taller than wide, so it isn't mistaken for a turned square. */
  diamond: {
    points: [
      [50, 3],
      [90, 50],
      [50, 97],
      [10, 50],
    ],
    radius: 10,
  },
  /** Wide at the foot, like a balance or a desk; wide enough at the top to hold the eyes. */
  trapezoid: {
    points: [
      [27, 14],
      [73, 14],
      [93, 84],
      [7, 84],
    ],
    radius: 9,
  },
};

/** The three outlines, as the SVG path data bot-avatars takes. */
export const CUSTOM_OUTLINES: Readonly<Record<CustomShape, string>> = {
  pentagon: roundedPolygon(CUSTOM_POLYGONS.pentagon.points, CUSTOM_POLYGONS.pentagon.radius),
  diamond: roundedPolygon(CUSTOM_POLYGONS.diamond.points, CUSTOM_POLYGONS.diamond.radius),
  trapezoid: roundedPolygon(CUSTOM_POLYGONS.trapezoid.points, CUSTOM_POLYGONS.trapezoid.radius),
};

/**
 * How bot-avatars draws a shape: one of its own types, or a custom outline on a type that
 * places the face (`path` replaces the body; the type keeps saying where the face sits).
 */
export interface ShapeRendering {
  type: BotAvatarType;
  path?: string;
}

export const SHAPE_RENDERING: Readonly<Record<Shape, ShapeRendering>> = {
  circle: { type: "circle" },
  square: { type: "square" },
  triangle: { type: "triangle" },
  hexagon: { type: "hexagon" },
  // The hexagon's face: centred, a little smaller than the circle's.
  pentagon: { type: "hexagon", path: CUSTOM_OUTLINES.pentagon },
  // The pill's face: centred and smaller, for the diamond's narrowing sides.
  diamond: { type: "pill", path: CUSTOM_OUTLINES.diamond },
  trapezoid: { type: "hexagon", path: CUSTOM_OUTLINES.trapezoid },
};
