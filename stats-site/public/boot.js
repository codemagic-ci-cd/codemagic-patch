// Run before first paint to restore the theme and start the watchdog even if the module
// fails to load.
(function boot() {
  try {
    var stored = window.localStorage.getItem("patch-stats.theme");
    if (stored === "dark" || stored === "light") {
      document.documentElement.setAttribute("data-theme", stored);
    }
  } catch (error) {
    // Storage can be blocked or absent; the prefers-color-scheme CSS applies.
  }

  window.setTimeout(function markScriptMissing() {
    if (document.documentElement.hasAttribute("data-state")) {
      return;
    }
    var banner = document.getElementById("page-banner");
    if (banner) {
      banner.className = "banner banner--danger";
      banner.textContent = "Stats are temporarily unavailable. The page script did not load.";
      banner.hidden = false;
    }
    var metas = document.querySelectorAll(".kpi-meta-text");
    for (var index = 0; index < metas.length; index += 1) {
      metas[index].textContent = "unavailable";
    }
    var state = document.getElementById("charts-state");
    if (state) {
      state.querySelector("p").textContent = "Stats are temporarily unavailable.";
      state.hidden = false;
    }
    var sections = ["updates", "velocity"];
    for (var position = 0; position < sections.length; position += 1) {
      var section = document.getElementById(sections[position]);
      if (section) {
        section.hidden = true;
      }
    }
  }, 10000);
})();
