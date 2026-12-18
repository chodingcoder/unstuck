// Takes a real screenshot of the example app (examples/stuck-shop) with its bug showing.
// The tests and the demo use this picture as "the screen the developer shares".
// Run: node scripts/make-example-screen.js
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../test/helpers/chrome.js';

const shop = fileURLToPath(new URL('../examples/stuck-shop', import.meta.url));
const out = fileURLToPath(new URL('../test/fixtures/screen.png', import.meta.url));
const port = 3917;

const server = spawn(process.execPath, ['server.js'], { cwd: shop, env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve) => server.stdout.once('data', resolve));

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ width: 1280, height: 720 });
  await page.goto(`http://localhost:${port}/`);
  await page.waitFor(`!document.getElementById('error').hidden`);
  writeFileSync(out, await page.screenshot());
  console.log(`saved ${out}`);
  console.log(await page.eval(`document.getElementById('error').textContent`));
} finally {
  await browser.close();
  server.kill();
}
