// Runs before the page draws, so a dark theme does not start as a light page. It is a file because
// the dashboard's content security policy blocks inline scripts.
try {
  const theme =
    localStorage.getItem("ae-theme") || localStorage.getItem("ae-setup-theme") || "system";
  const prefersDark = matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme = theme;
  document.documentElement.classList.toggle(
    "dark",
    theme === "dark" || (theme === "system" && prefersDark),
  );
} catch {
  document.documentElement.dataset.theme = "system";
}
