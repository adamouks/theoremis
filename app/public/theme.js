// Sets the appearance on <html> before the first paint, so the window never opens in the other
// one: dark or light as chosen in Theoremis, else as the system is. src/lib/theme.ts takes over
// once the app runs, and keeps the choice under the same key.
(function () {
  var choice = null;
  try {
    choice = window.localStorage.getItem("theoremis.theme");
  } catch (e) {}
  var dark = choice === "dark" || (choice !== "light" && !!window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  var root = document.documentElement;
  root.setAttribute("data-theme", dark ? "dark" : "light");
  root.style.colorScheme = dark ? "dark" : "light";
})();
