// Light/dark theme switch. Loaded as a blocking classic script in <head> so the saved choice is
// applied before first paint (no inline script: the CSP allows only self-hosted files).
// Storage: this stores ONLY the theme choice ("light" or "dark") under one localStorage key.
// No document data, file names or other state is ever written to any storage.
(function () {
  var KEY = "theme";
  var root = document.documentElement;
  var media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function saved() {
    try { var v = localStorage.getItem(KEY); return v === "light" || v === "dark" ? v : null; }
    catch (e) { return null; }
  }
  function current() { return saved() || (media && media.matches ? "dark" : "light"); }

  // Only set data-theme when the user has chosen; otherwise CSS follows prefers-color-scheme.
  var initial = saved();
  if (initial) root.setAttribute("data-theme", initial);

  function sync(btn) {
    var dark = current() === "dark";
    btn.setAttribute("aria-pressed", dark ? "true" : "false");
    btn.title = dark ? "Dark mode is on. Switch to light mode" : "Light mode is on. Switch to dark mode";
  }

  function init() {
    var btn = document.getElementById("theme-toggle");
    if (!btn) return;
    sync(btn);
    btn.addEventListener("click", function () {
      var next = current() === "dark" ? "light" : "dark";
      root.setAttribute("data-theme", next);
      try { localStorage.setItem(KEY, next); } catch (e) { /* storage blocked: choice lasts this page only */ }
      sync(btn);
    });
    if (media && media.addEventListener) media.addEventListener("change", function () { sync(btn); });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
