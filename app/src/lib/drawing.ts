// Drawings: illustrations that aren't graphs of equations (a packing of squares, a tiling, a
// construction, a graph of vertices and edges), written as one SVG in a ```svg block. Theoremis
// shows a drawing as an image, so nothing in it runs and nothing outside it loads. This checks a
// drawing without a DOM, so the collaborator can be told what to fix, and readies it for showing.

/** A ```svg block in a document's source: its code. */
export const DRAWING_FENCE = /```svg[ \t]*\n([\s\S]*?)\n```/g;

/** Whether a drawing's code has arrived whole, as it streams. */
export function isComplete(code: string): boolean {
  return /<\/svg\s*>\s*$/i.test(code.trim());
}

export interface DrawingProblem {
  /** 1-based, counted in the drawing's code. */
  line: number;
  message: string;
}

export interface DrawingCheck {
  problems: DrawingProblem[];
  /** Its size in its own units: from its viewBox, else its width and height. */
  width?: number;
  height?: number;
  /** What it shows, from its <title>. */
  title?: string;
}

/** The entities XML defines; any other (HTML's &le;, &nbsp;…) stops a drawing from showing. */
const XML_ENTITIES = new Set(["amp", "lt", "gt", "quot", "apos"]);
const NAME_START = /[A-Za-z_:]/;
const NAME = /^[A-Za-z_:][\w:.-]*/;

/** The checks a drawing passes before it is shown or put in a document. */
export function checkDrawing(code: string): DrawingCheck {
  const text = code.trim();
  const problems: DrawingProblem[] = [];
  const lineAt = (index: number) => {
    let line = 1;
    for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
    return line;
  };
  const problem = (index: number, message: string) => {
    if (problems.length < 20) problems.push({ line: lineAt(index), message });
  };

  /** Checks the `&`s in text or an attribute value starting at `offset`. */
  const entities = (segment: string, offset: number) => {
    for (const match of segment.matchAll(/&([^;\s&<]{0,12})(;?)/g)) {
      const [whole, name, semi] = match;
      const at = offset + (match.index ?? 0);
      if (semi && (XML_ENTITIES.has(name) || /^#\d+$/.test(name) || /^#x[\da-f]+$/i.test(name))) continue;
      if (semi && /^\w+$/.test(name)) problem(at, `“${whole}” isn’t defined in SVG: write the character itself (such as ≤ or a space) or a numeric reference such as &#8804;.`);
      else problem(at, "A bare “&” must be written “&amp;”.");
    }
  };

  const stack: { name: string; at: number }[] = [];
  let root: { name: string; attributes: Map<string, string>; at: number } | null = null;
  let closed = false;
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    const segment = text.slice(i, lt < 0 ? text.length : lt);
    if (segment.trim()) {
      if (!root) problem(i, "The drawing must start with <svg>.");
      else if (closed) problem(i, "There’s text after </svg>.");
      entities(segment, i);
    }
    if (lt < 0) break;

    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      if (end < 0) {
        problem(lt, "A comment is never closed with -->.");
        break;
      }
      i = end + 3;
      continue;
    }
    if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt);
      if (end < 0) {
        problem(lt, "A <![CDATA[ section is never closed with ]]>.");
        break;
      }
      i = end + 3;
      continue;
    }
    if (text.startsWith("<?", lt) || text.startsWith("<!", lt)) {
      const end = text.indexOf(">", lt);
      if (end < 0) {
        problem(lt, "A declaration is never closed with >.");
        break;
      }
      i = end + 1;
      continue;
    }

    if (text[lt + 1] === "/") {
      const name = NAME.exec(text.slice(lt + 2))?.[0];
      const end = text.indexOf(">", lt);
      if (!name || end < 0) {
        problem(lt, "A closing tag is cut short.");
        break;
      }
      const open = stack.pop();
      if (!open) problem(lt, `</${name}> closes nothing that is open.`);
      else if (open.name !== name) {
        problem(lt, `</${name}> closes <${open.name}>, which needs </${open.name}> first.`);
        // Recover as a reader would: assume the right tag was closed.
        const match = stack.map((s) => s.name).lastIndexOf(name);
        if (match >= 0) stack.length = match;
      }
      if (!stack.length && root) closed = true;
      i = end + 1;
      continue;
    }

    if (!NAME_START.test(text[lt + 1] ?? "")) {
      problem(lt, "A “<” in text must be written “&lt;”.");
      i = lt + 1;
      continue;
    }

    // A start tag: its name, then its attributes, each name="value".
    const name = NAME.exec(text.slice(lt + 1))![0];
    let j = lt + 1 + name.length;
    const attributes = new Map<string, string>();
    let selfClosing = false;
    let ended = false;
    while (j < text.length) {
      while (/\s/.test(text[j] ?? "")) j++;
      if (text[j] === ">") {
        ended = true;
        j++;
        break;
      }
      if (text.startsWith("/>", j)) {
        ended = selfClosing = true;
        j += 2;
        break;
      }
      const attribute = NAME.exec(text.slice(j))?.[0];
      if (!attribute) {
        problem(j, `<${name}> has something that isn’t an attribute in it.`);
        const end = text.indexOf(">", j);
        j = end < 0 ? text.length : end;
        continue;
      }
      j += attribute.length;
      while (/\s/.test(text[j] ?? "")) j++;
      if (text[j] !== "=") {
        problem(j, `The attribute ${attribute} on <${name}> needs a value, as ${attribute}="…".`);
        continue;
      }
      j++;
      while (/\s/.test(text[j] ?? "")) j++;
      const quote = text[j];
      if (quote !== '"' && quote !== "'") {
        problem(j, `The value of ${attribute} on <${name}> must be in quotes.`);
        while (j < text.length && !/[\s>]/.test(text[j])) j++;
        continue;
      }
      const close = text.indexOf(quote, j + 1);
      if (close < 0) {
        problem(j, `The value of ${attribute} on <${name}> is never closed.`);
        j = text.length;
        break;
      }
      const value = text.slice(j + 1, close);
      if (value.includes("<")) problem(j, `The value of ${attribute} on <${name}> has a “<” in it: write “&lt;”.`);
      entities(value, j + 1);
      if (attributes.has(attribute)) problem(j, `<${name}> has ${attribute} twice.`);
      attributes.set(attribute, value);
      j = close + 1;
    }
    if (!ended) {
      problem(lt, `<${name}> is never closed with >.`);
      break;
    }

    if (!root) {
      root = { name, attributes, at: lt };
      if (name !== "svg") problem(lt, `The drawing must be one <svg> element, not <${name}>.`);
    } else if (closed) {
      problem(lt, "There’s more after </svg>: a drawing is one <svg> element.");
    }
    inspect(name, attributes, lt, problem);
    if (!selfClosing) stack.push({ name, at: lt });
    else if (!stack.length) closed = true;
    i = j;
  }

  for (const open of stack.reverse()) problem(open.at, `<${open.name}> is never closed.`);
  const outside = /@import|url\(\s*['"]?(?:https?:|\/\/)/i.exec(text);
  if (outside) problem(outside.index, "A drawing can’t load styles, fonts or images from outside.");
  if (!root) {
    if (!problems.length) problem(0, "The drawing is empty: write one <svg> element.");
    return { problems };
  }

  const size = sizeOf(root.attributes);
  if (!size && root.name === "svg") problem(root.at, 'Give the <svg> a viewBox, such as viewBox="0 0 400 300", so it scales to fit.');
  return { problems, ...(size ?? {}), ...titleOf(text) };
}

/** What can't be drawn in an image: scripts, embedded HTML, and anything loaded from outside. */
function inspect(name: string, attributes: Map<string, string>, at: number, problem: (at: number, message: string) => void) {
  if (name === "script") problem(at, "Scripts don’t run in a drawing: leave <script> out.");
  if (name === "foreignObject") problem(at, "<foreignObject> isn’t drawn: write labels with <text>.");
  for (const [attribute, value] of attributes) {
    if (/^on/i.test(attribute)) problem(at, `Event handlers don’t run in a drawing: leave ${attribute} out.`);
    if ((attribute === "href" || attribute === "xlink:href") && !/^(#|data:)/.test(value.trim()))
      problem(at, `A drawing can’t load ${value.trim() || "files"} from outside: draw it, or refer only to elements inside it (href="#id").`);
  }
}

/** A drawing's size in its own units: its viewBox's, else its width and height in plain numbers. */
function sizeOf(attributes: Map<string, string>): { width: number; height: number } | null {
  const box = attributes
    .get("viewBox")
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (box?.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0) return { width: box[2], height: box[3] };
  const length = (value: string | undefined) => (value && /^\s*[\d.]+\s*(px)?\s*$/.test(value) ? parseFloat(value) : NaN);
  const width = length(attributes.get("width"));
  const height = length(attributes.get("height"));
  return width > 0 && height > 0 ? { width, height } : null;
}

function titleOf(text: string): { title?: string } {
  const raw = /<title(?:\s[^>]*)?>([\s\S]*?)<\/title\s*>/.exec(text)?.[1];
  const title = raw
    ?.replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([\da-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  return title ? { title } : {};
}

/** The box a drawing is shown in: about a column wide, and never too tall. */
export const SHOWN = { width: 560, height: 420 };

export interface Drawing {
  /** The SVG as an image needs it: its namespaces declared, and sized to be shown. */
  svg: string;
  /** Its size on screen in CSS pixels, before it shrinks to fit a narrower column. */
  width: number;
  height: number;
  title?: string;
}

const ATTRIBUTE = (name: string) => new RegExp(`\\s${name}\\s*=\\s*("[^"]*"|'[^']*')`);

/**
 * A drawing ready to show, or null when its code isn't one SVG. One that gives only a viewBox
 * is fitted to the column; one that gives a width and height keeps them, shrunk if they don't
 * fit. The namespaces an image needs, which models sometimes leave out, are added.
 */
export function prepareDrawing(code: string): Drawing | null {
  const text = code.trim();
  const start = /<svg[\s>/]/.exec(text);
  if (!start || !isComplete(text)) return null;
  const tagEnd = text.indexOf(">", start.index);
  if (tagEnd < 0) return null;
  let tag = text.slice(start.index + 4, tagEnd);
  const value = (name: string) => ATTRIBUTE(name).exec(tag)?.[1].slice(1, -1);
  const length = (v: string | undefined) => (v && /^\s*[\d.]+\s*(px)?\s*$/.test(v) ? parseFloat(v) : NaN);
  const box = value("viewBox")?.trim().split(/[\s,]+/).map(Number);
  const viewBox = box?.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0 ? { width: box[2], height: box[3] } : null;
  const given = { width: length(value("width")), height: length(value("height")) };
  const sized = given.width > 0 && given.height > 0;

  let natural = { width: 400, height: 300 };
  if (sized) natural = given;
  else if (viewBox) {
    const fit = Math.min(SHOWN.width / viewBox.width, SHOWN.height / viewBox.height);
    natural = { width: viewBox.width * fit, height: viewBox.height * fit };
  }
  const shrink = Math.min(1, SHOWN.width / natural.width, SHOWN.height / natural.height);
  const width = Math.max(1, Math.round(natural.width * shrink));
  const height = Math.max(1, Math.round(natural.height * shrink));

  let added = "";
  if (!/\sxmlns\s*=/.test(tag)) added += ' xmlns="http://www.w3.org/2000/svg"';
  if (/xlink:/.test(text) && !/\sxmlns:xlink\s*=/.test(tag)) added += ' xmlns:xlink="http://www.w3.org/1999/xlink"';
  // Without a viewBox a drawing doesn't scale; its width and height give one.
  if (!viewBox && sized) added += ` viewBox="0 0 ${given.width} ${given.height}"`;
  tag = tag.replace(new RegExp(ATTRIBUTE("(?:width|height)").source, "g"), "");
  const svg = `${text.slice(0, start.index)}<svg${added}${tag} width="${width}" height="${height}"${text.slice(tagEnd)}`;
  const title = checkDrawing(text).title;
  return { svg, width, height, ...(title ? { title } : {}) };
}

/** The drawing as an image's source. */
export function drawingUrl(drawing: Drawing): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(drawing.svg)}`;
}

/** Characters of a drawing's code shown to the collaborator in an overview of the document. */
const SHOWN_CODE = 1200;

/**
 * Long drawings cut short, for an overview of the document that has to fit in the model's
 * request. The drawing itself is unchanged; where to read it whole is said in its place.
 */
export function abbreviateDrawings(text: string, whole: string): string {
  return text.replace(/```svg[ \t]*\n([\s\S]*?)\n```/g, (fence, code: string) => {
    if (code.length <= SHOWN_CODE) return fence;
    const title = checkDrawing(code).title;
    return `\`\`\`svg\n${code.slice(0, SHOWN_CODE)}\n[… ${code.length - SHOWN_CODE} more characters of this drawing${title ? ` (“${title}”)` : ""}; ${whole}]\n\`\`\``;
  });
}
