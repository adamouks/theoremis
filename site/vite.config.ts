import { defineConfig, type Plugin } from "vite";
import katex from "katex";

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };

/**
 * Typesets the page's mathematics when the site is built: every `<span data-tex="…"></span>` in
 * index.html is filled with KaTeX's markup, so visitors load KaTeX's stylesheet and fonts but no
 * script. A formula KaTeX can't parse fails the build.
 */
function typesetMath(): Plugin {
  return {
    name: "theoremis-typeset-math",
    transformIndexHtml: {
      order: "pre",
      handler: (html) =>
        html.replace(/<span data-tex="([^"]*)"([^>]*)><\/span>/g, (_, source: string, rest: string) => {
          const tex = source.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity]);
          return `<span class="tex"${rest}>${katex.renderToString(tex, { throwOnError: true })}</span>`;
        }),
    },
  };
}

// theoremis.com: a static page built from index.html.
export default defineConfig({
  plugins: [typesetMath()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  server: {
    port: 1430,
  },
});
