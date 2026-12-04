// Runs before the first paint (a blocking script, since the CSP allows no inline ones): pins
// the stored Light or Dark look on <html> so a pinned theme never flashes the system one.
// Mirrors `applyStoredTheme` in src/features/settings/theme.ts, which owns the key.
try {
  var pinned = localStorage.getItem('keys.theme');
  if (pinned === 'light' || pinned === 'dark')
    document.documentElement.setAttribute('data-theme', pinned);
} catch {
  // Storage refused: the system look applies.
}
