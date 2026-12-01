'use strict';

/** Custom macOS close, minimize, and full-screen buttons. The main process hides the native ones. */
(() => {
  const api = window.comic;
  if (api.platform !== 'darwin') return;

  const controls = document.getElementById('windowControls');
  document.body.classList.add('mac');
  controls.hidden = false;

  // Like the native buttons, these never take keyboard focus.
  controls.addEventListener('mousedown', (event) => event.preventDefault());
  controls.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const action = button.dataset.action === 'fullscreen' && event.altKey ? 'zoom' : button.dataset.action;
    api.windowControl(action);
  });

  // Holding Option turns the green button into zoom, as on macOS.
  const showAlt = (event) => controls.classList.toggle('alt', event.altKey);
  window.addEventListener('keydown', showAlt);
  window.addEventListener('keyup', showAlt);
  window.addEventListener('blur', () => controls.classList.remove('alt'));

  api.onWindowState(({ focused, fullScreen }) => {
    document.body.classList.toggle('window-blurred', !focused);
    document.body.classList.toggle('fullscreen', fullScreen);
  });
})();
