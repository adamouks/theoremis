import { describe, expect, it } from "vitest";
import { abbreviateDrawings, checkDrawing, drawingUrl, isComplete, prepareDrawing } from "./drawing";

const packing = `<svg viewBox="0 0 400 300">
  <title>Five unit squares in a square of side 2 + 1/√2</title>
  <rect x="10" y="10" width="100" height="100" fill="none" stroke="black"/>
  <text x="20" y="290" font-family="serif">s = 2 + 1/√2 &#8776; 2.707</text>
</svg>`;

const problems = (code: string) => checkDrawing(code).problems.map((p) => `${p.line}: ${p.message}`);

describe("drawings", () => {
  it("passes a well-formed drawing, with its size and title", () => {
    expect(checkDrawing(packing)).toEqual({ problems: [], width: 400, height: 300, title: "Five unit squares in a square of side 2 + 1/√2" });
    expect(isComplete(packing)).toBe(true);
    expect(isComplete(packing.slice(0, -10))).toBe(false);
  });

  it("says where text breaks the XML an image needs", () => {
    expect(problems('<svg viewBox="0 0 10 10">\n<text>a\n< b</text>\n</svg>')).toEqual(["3: A “<” in text must be written “&lt;”."]);
    expect(problems('<svg viewBox="0 0 10 10"><text>a &le; b &amp; c</text></svg>')[0]).toContain("“&le;” isn’t defined in SVG");
    expect(problems('<svg viewBox="0 0 10 10"><text>A & B</text></svg>')).toEqual(["1: A bare “&” must be written “&amp;”."]);
    expect(problems("<svg viewBox='0 0 10 10'><rect width=10/></svg>")[0]).toContain("must be in quotes");
  });

  it("finds tags that are closed wrongly or not at all", () => {
    expect(problems('<svg viewBox="0 0 1 1"><g><rect/></svg>')).toEqual(["1: </svg> closes <g>, which needs </g> first."]);
    expect(problems('<svg viewBox="0 0 1 1">\n<g>')).toEqual(["2: <g> is never closed.", "1: <svg> is never closed."]);
    expect(problems('<svg viewBox="0 0 1 1"></svg>\n<rect/>')).toEqual(["2: There’s more after </svg>: a drawing is one <svg> element."]);
    expect(problems('<div><svg viewBox="0 0 1 1"></svg></div>')[0]).toBe("1: The drawing must be one <svg> element, not <div>.");
    expect(problems("")).toEqual(["1: The drawing is empty: write one <svg> element."]);
  });

  it("refuses what an image can't draw", () => {
    const found = problems(
      '<svg viewBox="0 0 1 1"><script>alert(1)</script><foreignObject/><image href="https://example.com/a.png"/><use href="#s"/><rect onclick="x()"/><style>@import url(https://x/y.css);</style></svg>',
    );
    expect(found).toHaveLength(5);
    expect(found.join("\n")).toMatch(/Scripts don’t run[\s\S]*foreignObject[\s\S]*can’t load https:\/\/example\.com\/a\.png[\s\S]*Event handlers[\s\S]*styles, fonts or images/);
  });

  it("asks for a viewBox when it has no size", () => {
    expect(problems("<svg><rect/></svg>")).toEqual(['1: Give the <svg> a viewBox, such as viewBox="0 0 400 300", so it scales to fit.']);
    expect(checkDrawing('<svg width="200px" height="100"></svg>')).toMatchObject({ problems: [], width: 200, height: 100 });
  });

  it("readies a drawing for an image: namespaces, a viewBox, and a size that fits", () => {
    const shown = prepareDrawing(packing)!;
    expect(shown.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" width="560" height="420">\n  <title>')).toBe(true);
    expect(shown).toMatchObject({ width: 560, height: 420, title: "Five unit squares in a square of side 2 + 1/√2" });
    // A viewBox alone is fitted to the column; a width and height are kept, shrunk to fit.
    expect(prepareDrawing('<svg viewBox="0 0 200 800"></svg>')).toMatchObject({ width: 105, height: 420 });
    const square = prepareDrawing('<svg viewBox="0 0 10 10" width="400" height="400"><rect/></svg>')!;
    expect(square).toMatchObject({ width: 400, height: 400 });
    expect(square.svg).toBe('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="400" height="400"><rect/></svg>');
    const sized = prepareDrawing('<svg width="40" height="30"><use xlink:href="#a"/></svg>')!;
    expect(sized.svg).toBe('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 40 30" width="40" height="30"><use xlink:href="#a"/></svg>');
    expect(prepareDrawing('<svg width="1200" height="300"></svg>')).toMatchObject({ width: 560, height: 140 });
    expect(prepareDrawing("<svg viewBox='0 0 1 1'>")).toBeNull();
    expect(prepareDrawing("A square.")).toBeNull();
    expect(drawingUrl(shown).startsWith("data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns")).toBe(true);
  });

  it("cuts long drawings short in an overview, saying where to read them whole", () => {
    const long = `\`\`\`svg\n<svg viewBox="0 0 1 1"><title>Many squares</title>${"<rect/>".repeat(400)}</svg>\n\`\`\``;
    const brief = abbreviateDrawings(`Before.\n\n${long}\n\nAfter.`, "read_document shows it whole");
    expect(brief).toMatch(/^Before\.\n\n```svg\n<svg viewBox="0 0 1 1"><title>Many squares<\/title><rect\/>/);
    expect(brief).toContain("[… 1656 more characters of this drawing (“Many squares”); read_document shows it whole]\n```\n\nAfter.");
    expect(abbreviateDrawings(`\`\`\`svg\n${packing}\n\`\`\``, "")).toBe(`\`\`\`svg\n${packing}\n\`\`\``);
  });
});
