// theoremis.com: the fonts and styles, the Download buttons, and the updates form. The page's
// mathematics is typeset when the site is built (see vite.config.ts).
import "@fontsource-variable/atkinson-hyperlegible-next/wght.css";
import "katex/dist/katex.min.css";
import "./site.css";
import { setUpDownloads } from "./download";

/** Set VITE_UPDATES_ENDPOINT to a form backend (Buttondown, Formspree, …) to collect emails. */
const UPDATES_ENDPOINT = (import.meta.env.VITE_UPDATES_ENDPOINT as string | undefined) ?? "";

/** The updates form stays hidden until a mailing list is connected; the releases page stands in. */
function setUpUpdates() {
  const form = document.getElementById("updates-form") as HTMLFormElement | null;
  if (!form || !UPDATES_ENDPOINT) return;
  const status = form.querySelector<HTMLElement>("[data-updates-status]");
  const button = form.querySelector<HTMLButtonElement>("button[type=submit]");
  form.hidden = false;

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (status) status.textContent = "";
    if (button) button.disabled = true;
    try {
      const response = await fetch(UPDATES_ENDPOINT, {
        method: "POST",
        body: new FormData(form),
        headers: { Accept: "application/json" },
      });
      if (!response.ok) throw new Error(String(response.status));
      form.reset();
      if (status) status.textContent = "Subscribed. We’ll write when there’s a new version.";
    } catch {
      if (status) status.textContent = "That didn’t go through. Try again in a moment.";
    } finally {
      if (button) button.disabled = false;
    }
  });
}

setUpUpdates();
void setUpDownloads();
