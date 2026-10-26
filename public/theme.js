// Light / Dark / System switch in the top bar. The choice is kept in
// localStorage (per browser); "system" removes it and follows the OS.
const STORAGE_KEY = "theme";
const root = document.documentElement;
const buttons = [...document.querySelectorAll("[data-theme-option]")];

function readChoice() {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');

function apply(choice) {
  if (choice === "system") delete root.dataset.theme;
  else root.dataset.theme = choice;
  // Tell the browser too, so its own canvas and controls switch at once.
  if (colorSchemeMeta) colorSchemeMeta.content = choice === "system" ? "light dark" : choice;
  for (const button of buttons) {
    button.setAttribute("aria-pressed", String(button.dataset.themeOption === choice));
  }
}

for (const button of buttons) {
  button.addEventListener("click", () => {
    const choice = button.dataset.themeOption;
    try {
      if (choice === "system") localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, choice);
    } catch {
      // Storage blocked: the switch still works for this page view.
    }
    apply(choice);
  });
}

apply(readChoice());
