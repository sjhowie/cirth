import { ui } from '../lib.mjs';
import { openSync, closeSync } from 'node:fs';

export const name = '17 access denied';

// A file a normal user may not read on Windows 11. Windows used to report it as missing to
// `Path::exists`, so the open dropped it without a word.
const DENIED = 'C:\\Windows\\Panther\\setupact.log';

function readable(p) {
  try {
    closeSync(openSync(p, 'r'));
    return true;
  } catch (e) {
    return e.code !== 'EPERM' && e.code !== 'EACCES' ? null : false;
  }
}

export async function run(t) {
  const r = readable(DENIED);
  if (r !== false) return t.skip(r ? `${DENIED} is readable here (elevated?)` : `${DENIED} is missing`);
  const app = await t.launch({ args: [DENIED] });
  const page = app.page;
  await page.waitForSelector('.toast.error', { timeout: 10000 }).catch(() => {});
  const msg = (await ui.toasts(page)).find((x) => x.kind === 'error')?.text ?? '';
  t.ok(/setupact\.log/.test(msg), `error toast names the file (${msg})`);
  t.ok(/administrator/.test(msg), 'error toast says it may need administrator rights');
  t.ok((await ui.tabs(page)).every((x) => x.title !== 'setupact.log'), 'no tab opened for the unreadable file');
}
