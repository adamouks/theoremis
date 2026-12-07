import { botAvatarPresets } from "bot-avatars";
import { describe, expect, it } from "vitest";
import { CUSTOM_OUTLINES, CUSTOM_POLYGONS, HUE_COLORS, HUES, IDENTITIES, identityOf, roundedPolygon, SHAPE_RENDERING, SHAPES, type Shape } from "./identity";
import { COUNCIL_ROLES, DOCUMENT_TOOLS, isRoleId, READ_ONLY_TOOLS, RECRUITABLE, ROLE_IDS, roleFromName, ROLES, type ToolName } from "./roles";
import { specsFor, toolNamesFor } from "./tools";

const TOOLS: ToolName[] = [
  "read_document",
  "list_documents",
  "edit_block",
  "insert_block",
  "delete_block",
  "set_status",
  "set_title",
  "check_lean",
  "search_literature",
  "add_reference",
  "check_graph",
  "check_drawing",
  "read_blocks",
  "read_findings",
  "record_finding",
  "assess_finding",
  "audit_statement",
  "request_help",
  "compute",
];

describe("the role registry", () => {
  it("has 42 roles, each with a stable unique id, in eight families of the specified sizes", () => {
    expect(ROLE_IDS).toHaveLength(42);
    expect(new Set(ROLE_IDS).size).toBe(42);
    const families: Record<string, number> = {};
    for (const id of ROLE_IDS) families[ROLES[id].family] = (families[ROLES[id].family] ?? 0) + 1;
    expect(families).toEqual({ orchestration: 4, discovery: 7, critical: 6, formal: 5, computational: 6, research: 5, communication: 4, council: 5 });
  });

  it("gives every role a name, a description, instructions, valid tools and a reasoning policy", () => {
    const names = new Set<string>();
    for (const id of ROLE_IDS) {
      const r = ROLES[id];
      expect(r.id).toBe(id);
      expect(r.name.trim()).not.toBe("");
      expect(r.description.trim()).not.toBe("");
      expect(r.instructions.length).toBeGreaterThan(40);
      for (const t of r.tools) expect(TOOLS).toContain(t);
      expect(new Set(r.tools).size).toBe(r.tools.length);
      expect(["light", "standard", "deep"]).toContain(r.reasoning.tier);
      expect(r.reasoning.rounds).toBeGreaterThanOrEqual(1);
      names.add(r.name);
    }
    expect(names.size).toBe(42);
  });

  it("keeps critics and the Council off the document: they judge, they don't write", () => {
    for (const id of ROLE_IDS) {
      const r = ROLES[id];
      if (r.family !== "critical" && r.family !== "council") continue;
      expect(r.tools.filter((t) => DOCUMENT_TOOLS.has(t))).toEqual([]);
    }
    // The ones that rule on objections can record a ruling.
    for (const id of ["adjudicator", "chief-verifier", "proof-auditor"] as const) expect(ROLES[id].tools).toContain("assess_finding");
    // Only the Statement Auditor audits a formal statement.
    expect(ROLE_IDS.filter((id) => ROLES[id].tools.includes("audit_statement"))).toEqual(["statement-auditor"]);
  });

  it("keeps the Generalist's tools exactly Auto mode's", () => {
    expect([...ROLES.generalist.tools].sort()).toEqual(TOOLS.slice(0, 12).sort());
  });

  it("separates who recruits whom", () => {
    expect(RECRUITABLE).not.toContain("generalist");
    expect(RECRUITABLE).not.toContain("chair");
    for (const id of COUNCIL_ROLES) expect(RECRUITABLE).not.toContain(id);
    expect([...COUNCIL_ROLES].sort()).toEqual(ROLE_IDS.filter((id) => ROLES[id].family === "council").sort());
    expect(RECRUITABLE.length + COUNCIL_ROLES.length + 2).toBe(42);
  });

  it("reads the names models and older seminars use", () => {
    expect(roleFromName("Prover 2")).toBe("prover");
    expect(roleFromName("  counterexample_hunter ")).toBe("counterexample-hunter");
    expect(roleFromName("Librarian")).toBe("literature-researcher");
    expect(roleFromName("Chief Verifier")).toBe("chief-verifier");
    expect(roleFromName("Wizard")).toBeUndefined();
    expect(roleFromName("")).toBeUndefined();
    expect(isRoleId("prover")).toBe(true);
    expect(isRoleId("Prover")).toBe(false);
  });

  it("drops tools this computer can't serve, and never invents one", () => {
    expect(toolNamesFor("formalizer", { lean: true, literature: true })).toContain("check_lean");
    expect(toolNamesFor("formalizer", { lean: false, literature: true })).not.toContain("check_lean");
    expect(toolNamesFor("literature-researcher", { lean: true, literature: false })).not.toContain("search_literature");
    for (const id of ROLE_IDS) {
      const names = toolNamesFor(id, { lean: true, literature: true });
      expect(specsFor(id, names).map((s) => s.name).sort()).toEqual([...names].sort());
    }
  });

  it("marks only tools without side effects as safe to run at once", () => {
    for (const t of READ_ONLY_TOOLS) expect(DOCUMENT_TOOLS.has(t)).toBe(false);
    expect(READ_ONLY_TOOLS.has("record_finding")).toBe(false);
    expect(READ_ONLY_TOOLS.has("check_lean")).toBe(false);
  });
});

describe("the permanent faces", () => {
  it("gives the 42 roles the 42 pairs of seven shapes and six colours, one each", () => {
    const pairs = new Set(ROLE_IDS.map((id) => `${IDENTITIES[id].shape}/${IDENTITIES[id].hue}`));
    expect(pairs.size).toBe(42);
    for (const shape of SHAPES) expect(ROLE_IDS.filter((id) => IDENTITIES[id].shape === shape)).toHaveLength(6);
    for (const hue of HUES) expect(ROLE_IDS.filter((id) => IDENTITIES[id].hue === hue)).toHaveLength(7);
    for (const id of ROLE_IDS) expect(IDENTITIES[id].color).toBe(HUE_COLORS[IDENTITIES[id].hue]);
  });

  it("keeps the Generalist the blue circle", () => {
    expect(identityOf("generalist")).toEqual({ role: "generalist", shape: "circle", hue: "blue", color: "#3F74D8" });
  });

  it("draws the three shapes bot-avatars lacks as closed, rounded outlines in its body box", () => {
    for (const [shape, path] of Object.entries(CUSTOM_OUTLINES)) {
      expect(path, shape).toMatch(/^M[\d.]+ [\d.]+A/);
      expect(path.trim().endsWith("Z")).toBe(true);
      const numbers = path.match(/-?\d+(\.\d+)?/g)!.map(Number);
      for (const n of numbers) expect(n).toBeGreaterThanOrEqual(-1);
      for (const n of numbers) expect(n).toBeLessThanOrEqual(101);
    }
    for (const shape of SHAPES) expect(SHAPE_RENDERING[shape]).toBeDefined();
  });

  it("gives every shape the library's eyes", () => {
    for (const shape of SHAPES) expect(botAvatarPresets[SHAPE_RENDERING[shape].type].face, shape).toBe("eyes");
  });

  it("keeps each drawn shape solid round its face, so its eyes always show", () => {
    // bot-avatars draws open eyes 25 apart and 12.6 wide, from 6 above the face's centre to 7
    // below, at the face's scale (EYE_GAP, EYE_RX and EYE_Y in its draw.ts). The library clips
    // the face to the body's outline, so an eye past the outline isn't drawn.
    const eyes = { halfWidth: 12.5 + 6.3, above: 6, below: 7 };
    const room = 3;
    for (const [shape, { points, radius }] of Object.entries(CUSTOM_POLYGONS)) {
      const { faceX, faceY, faceScale } = botAvatarPresets[SHAPE_RENDERING[shape as Shape].type];
      const corners = [-1, 1].flatMap((sx) => [-eyes.above, eyes.below].map((dy) => [faceX + sx * eyes.halfWidth * faceScale, faceY + dy * faceScale] as const));
      // The polygon goes round clockwise on screen, so its inside is to the right of every edge.
      // A point at least `radius` inside every edge is inside the rounded outline too.
      for (const [x, y] of corners) {
        points.forEach(([ax, ay], i) => {
          const [bx, by] = points[(i + 1) % points.length];
          const inside = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / Math.hypot(bx - ax, by - ay);
          expect(inside, `${shape}: the eyes near edge ${i + 1}`).toBeGreaterThanOrEqual(radius + room);
        });
      }
    }
  });

  it("rounds a polygon's corners with arcs", () => {
    const square = roundedPolygon(
      [
        [10, 10],
        [90, 10],
        [90, 90],
        [10, 90],
      ],
      8,
    );
    expect(square.match(/A/g)).toHaveLength(4);
    expect(square.trim().endsWith("Z")).toBe(true);
  });
});
