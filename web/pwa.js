/* WE ANIME — registro del service worker y botón de instalación en Android. */
const SW_URL = '/sw.js';

let deferredPrompt = null;

function installButton() {
  return document.getElementById('installBtn');
}

function refreshInstallButton() {
  const button = installButton();
  if (!button) return;
  button.hidden = !deferredPrompt;
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register(SW_URL, { scope: '/' });
  } catch (error) {
    console.warn('[we-anime] no se pudo registrar el service worker:', error);
  }
}

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredPrompt = event;
  refreshInstallButton();
});

window.addEventListener('appinstalled', () => {
  deferredPrompt = null;
  refreshInstallButton();
});

document.addEventListener('DOMContentLoaded', () => {
  const button = installButton();
  if (button) {
    button.addEventListener('click', async () => {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      try {
        await deferredPrompt.userChoice;
      } finally {
        deferredPrompt = null;
        refreshInstallButton();
      }
    });
  }
  refreshInstallButton();
});

if (document.readyState === 'complete') {
  registerServiceWorker();
} else {
  window.addEventListener('load', registerServiceWorker, { once: true });
}
