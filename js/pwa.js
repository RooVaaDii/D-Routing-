// Application installable : service worker, mises à jour et invitation à l'installer.
import { $, toast, store } from './util.js';
import { diag } from './diag.js';

const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let touched = false; // l'utilisateur a commencé à se servir de l'appli
addEventListener('pointerdown', () => { touched = true; }, { once: true });

export async function initPwa() {
  diag.log(standalone ? 'ouverte comme application' : 'ouverte dans le navigateur');
  navigator.storage?.persist?.().catch(() => {}); // demande à garder les tuiles en cache
  if (!('serviceWorker' in navigator)) return;
  const had = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !reloading) { reloading = true; location.reload(); } });
  try {
    const reg = await navigator.serviceWorker.register('sw.js');
    const offer = () => {
      const next = reg.waiting;
      if (!next || !navigator.serviceWorker.controller) return;
      const apply = () => next.postMessage({ type: 'activate' });
      // À peine ouverte et pas encore utilisée : on applique tout de suite. Sinon, on propose.
      if (!touched && performance.now() < 8000) apply();
      else toast('Une nouvelle version est prête.', { action: 'Mettre à jour', onAction: apply, ms: 0 });
    };
    offer();
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'installed') offer(); });
    });
    // L'appli installée reste ouverte des jours : on cherche une mise à jour à chaque retour.
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  } catch (e) { diag.log(`service worker : ${e.message}`); }
}

// --- Invitation à installer, après un premier parcours réussi ----------------------------------------

let prompt = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); prompt = e; });
const SHARE = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 15V3.5M8 7l4-3.8L16 7M7 11H5.5v9.5h13V11H17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export function inviteInstall() {
  if (standalone || store.get('dplus-install-no')) return;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  if (!prompt && !ios) return;
  $('install').querySelector('p').innerHTML = ios
    ? `Garde D+ Routing sur ton écran d’accueil : touche Partager ${SHARE} puis « Sur l’écran d’accueil ».`
    : 'Installe D+ Routing : elle s’ouvre en plein écran et démarre plus vite.';
  $('installGo').hidden = !prompt;
  $('install').hidden = false;
}
$('installGo').onclick = async () => { $('install').hidden = true; await prompt?.prompt(); prompt = null; };
$('installNo').onclick = () => { $('install').hidden = true; store.set('dplus-install-no', true); };
