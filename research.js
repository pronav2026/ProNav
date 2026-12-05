const themeButton = document.querySelector('.theme-toggle');
const root = document.documentElement;

function setTheme(dark) {
  if (dark) root.dataset.theme = 'dark';
  else delete root.dataset.theme;
  themeButton.textContent = dark ? 'Light' : 'Dark';
  themeButton.setAttribute('aria-label', dark ? 'Enable light theme' : 'Enable dark theme');
  themeButton.setAttribute('aria-pressed', String(dark));
  try {
    localStorage.setItem('pronav-theme', dark ? 'dark' : 'light');
  } catch {
    // The current theme still works if storage is unavailable.
  }
}

setTheme(root.dataset.theme === 'dark');
themeButton.addEventListener('click', () => setTheme(root.dataset.theme !== 'dark'));

for (const disclosure of document.querySelectorAll('.research-details')) {
  disclosure.addEventListener('toggle', () => {
    if (disclosure.open) return;
    for (const video of disclosure.querySelectorAll('video')) video.pause();
  });
}

function openLinkedDetails() {
  const target = document.getElementById(location.hash.slice(1));
  if (target instanceof HTMLDetailsElement) target.open = true;
}

openLinkedDetails();
window.addEventListener('hashchange', openLinkedDetails);
