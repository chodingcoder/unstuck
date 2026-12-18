// Makes a browser page "share" a picture instead of the real screen, so tests need no screen, no person and no picker.
// The returned text is JavaScript to run in the page before its own scripts.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const SCREEN_PNG = fileURLToPath(new URL('../fixtures/screen.png', import.meta.url));

/**
 * @param {{ surface?: 'window' | 'monitor' | 'browser', picture?: string, deny?: boolean }} [o]
 */
export function fakeScreenScript(o = {}) {
  const dataUrl = 'data:image/png;base64,' + readFileSync(o.picture ?? SCREEN_PNG).toString('base64');
  return `(() => {
    if (!navigator.mediaDevices) return; // about:blank
    const surface = ${JSON.stringify(o.surface ?? 'window')};
    const deny = ${JSON.stringify(!!o.deny)};
    const img = new Image();
    const loaded = new Promise((resolve) => (img.onload = resolve));
    img.src = ${JSON.stringify(dataUrl)};
    window.fakeScreen = { calls: 0, picture: img };
    navigator.mediaDevices.getDisplayMedia = async () => {
      window.fakeScreen.calls++;
      if (deny) throw new DOMException('Permission denied', 'NotAllowedError');
      await loaded;
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      // A canvas only sends a frame when it is drawn on: keep drawing.
      const draw = () => ctx.drawImage(window.fakeScreen.picture, 0, 0, canvas.width, canvas.height);
      draw();
      const timer = setInterval(draw, 100);
      const stream = canvas.captureStream(10);
      const track = stream.getVideoTracks()[0];
      const settings = track.getSettings.bind(track);
      track.getSettings = () => ({ ...settings(), displaySurface: surface });
      const stop = track.stop.bind(track);
      track.stop = () => { clearInterval(timer); stop(); };
      window.fakeScreen.track = track;
      return stream;
    };
  })();`;
}
