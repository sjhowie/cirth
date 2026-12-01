import { ed, ui, write, join, readFileSync, waitFor, sleep } from '../lib.mjs';

export const name = '03 tabs';

const lines = (p) => Array.from({ length: 300 }, (_, i) => `${p} line ${i + 1}`).join('\n');
const dirtyOf = async (page, title) => (await ui.tabs(page)).find((x) => x.title === title)?.dirty;

export async function run(t) {
  const dir = t.tmp();
  const files = ['a.txt', 'b.txt', 'c.txt'].map((f) => write(join(dir, f), lines(f[0])));
  const app = await t.launch({ args: files });
  const page = app.page;
  await page.waitForFunction(() => document.querySelectorAll('.strip .tab').length === 3, null, { timeout: 15000 });
  t.eq((await ui.tabs(page)).map((x) => x.title), ['a.txt', 'b.txt', 'c.txt'], 'three tabs open');
  t.eq(await ui.activeTitle(page), 'c.txt', 'last opened is active');

  // Keyboard tab switching, with the editor focused (its own keymap must not get the keys first).
  await ed.focus(page);
  const switches = [
    ['Control+Tab', 'a.txt', 'Ctrl+Tab wraps from the last tab to the first'],
    ['Control+Tab', 'b.txt', 'Ctrl+Tab moves to the next tab'],
    ['Control+Shift+Tab', 'a.txt', 'Ctrl+Shift+Tab moves to the previous tab'],
    ['Control+PageUp', 'c.txt', 'Ctrl+PgUp wraps from the first tab to the last'],
    ['Control+PageDown', 'a.txt', 'Ctrl+PgDn moves to the next tab'],
    ['Control+2', 'b.txt', 'Ctrl+2 goes to the second tab'],
    ['Control+9', 'c.txt', 'Ctrl+9 goes to the last tab'],
    ['Control+5', 'c.txt', 'Ctrl+5 with three tabs does nothing'],
  ];
  for (const [key, want, label] of switches) {
    await page.keyboard.press(key);
    t.eq(await ui.activeTitle(page), want, label);
  }
  t.eq((await ed.doc(page)).split('\n')[0], 'c line 1', 'editor shows the switched-to document');
  t.eq(await ed.doc(page).then((d) => d.includes('\t')), false, 'Ctrl+Tab inserted no tab character');
  t.eq(await page.locator('aside.sidebar').count(), 0, 'sidebar hidden when launched with files only (no folder)');
  await page.keyboard.press('Control+b');
  await page.locator('aside.sidebar .empty').waitFor({ timeout: 5000 });
  t.ok((await page.locator('aside.sidebar .empty').innerText()).includes('No folder open'), 'Ctrl+B shows the empty Explorer when no folder is open');
  await page.keyboard.press('Control+b');
  t.eq(await page.locator('aside.sidebar').count(), 0, 'Ctrl+B hides the sidebar again');

  // Edit each. a.txt gets two separate undo groups (start, then end) and is left scrolled.
  await ui.clickTab(page, 'a.txt');
  await ed.focus(page);
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('Y1');
  await sleep(700); // outside CodeMirror's 500 ms history grouping window
  await page.keyboard.press('Control+End');
  await page.keyboard.type('X1');
  await page.evaluate(() => (document.querySelector('.cm-scroller').scrollTop = 1500));
  await sleep(200);
  const aScroll = await ed.scrollTop(page);
  t.ok(aScroll > 1000, `a.txt scrolled (scrollTop ${aScroll})`);

  await ui.clickTab(page, 'b.txt');
  await ed.typeAtEnd(page, 'B1');
  await ui.clickTab(page, 'c.txt');
  await ed.typeAtEnd(page, 'C1');

  await waitFor(async () => (await ui.tabs(page)).every((x) => x.dirty), { label: 'all tabs dirty', timeout: 4000 }).catch(() => {});
  t.eq((await ui.tabs(page)).map((x) => x.dirty), [true, true, true], 'dirty dots on all three edited tabs');
  t.ok(/^● c\.txt/.test(await page.title()), `window title marks dirty (${await page.title()})`);

  // Switching preserves content.
  await ui.clickTab(page, 'a.txt');
  const aDoc = await ed.doc(page);
  t.ok(aDoc.startsWith('Y1a line 1\n') && aDoc.endsWith('a line 300X1'), 'a.txt content kept after switching away and back');
  const back = await ed.scrollTop(page);
  t.ok(Math.abs(back - aScroll) < 5, `a.txt scroll position restored (${aScroll} -> ${back})`);
  await ui.clickTab(page, 'b.txt');
  t.ok((await ed.doc(page)).endsWith('b line 300B1'), 'b.txt content kept');
  await ui.clickTab(page, 'c.txt');
  t.ok((await ed.doc(page)).endsWith('c line 300C1'), 'c.txt content kept');
  t.ok(!(await ed.doc(page)).includes('B1') && !(await ed.doc(page)).includes('X1'), 'no cross-tab content bleed');

  // Undo after switching back undoes the right edit (X1, the last one in a.txt), not Y1 and not another tab's edit.
  await ui.clickTab(page, 'a.txt');
  await ed.focus(page);
  await page.keyboard.press('Control+z');
  let d = await ed.doc(page);
  t.ok(d.startsWith('Y1a line 1\n') && d.endsWith('a line 300'), 'first Ctrl+Z removes X1 only');
  await page.keyboard.press('Control+z');
  d = await ed.doc(page);
  t.ok(d.startsWith('a line 1\n') && d.endsWith('a line 300'), 'second Ctrl+Z removes Y1');
  await waitFor(async () => !(await dirtyOf(page, 'a.txt')), { label: 'a.txt clean after undoing to saved state', timeout: 3000 }).catch(() => {});
  t.ok(!(await dirtyOf(page, 'a.txt')), 'a.txt is clean again after undoing everything');
  await page.keyboard.press('Control+y');
  t.ok((await ed.doc(page)).startsWith('Y1a line 1\n'), 'redo works after tab switches');
  await ui.clickTab(page, 'b.txt');
  t.ok((await ed.doc(page)).endsWith('b line 300B1'), 'b.txt untouched by a.txt undo');

  // Ctrl+W on a dirty tab: modal; Cancel keeps; Don't Save closes.
  await ui.clickTab(page, 'b.txt');
  await ed.focus(page);
  await page.keyboard.press('Control+w');
  await ui.dialog(page).waitFor();
  t.ok(/Save changes to b\.txt\?/.test(await ui.dialog(page).innerText()), 'close prompt names the file');
  await ui.dialogButton(page, 'Cancel').click();
  await ui.dialog(page).waitFor({ state: 'detached' });
  t.eq((await ui.tabs(page)).map((x) => x.title), ['a.txt', 'b.txt', 'c.txt'], 'Cancel keeps the tab');
  t.ok(await dirtyOf(page, 'b.txt'), 'tab still dirty after Cancel');

  await page.keyboard.press('Control+w');
  await ui.dialog(page).waitFor();
  await ui.dialogButton(page, "Don't Save").click();
  await ui.dialog(page).waitFor({ state: 'detached' });
  t.eq((await ui.tabs(page)).map((x) => x.title), ['a.txt', 'c.txt'], "Don't Save closes the tab");
  t.ok(readFileSync(files[1], 'utf8') === lines('b'), "Don't Save leaves b.txt on disk unchanged");
  t.eq(await ui.activeTitle(page), 'c.txt', 'neighbour tab becomes active');

  // The Save button of the prompt writes the file and closes the tab.
  await page.keyboard.press('Control+w');
  await ui.dialog(page).waitFor();
  await ui.dialogButton(page, 'Save').first().click();
  await ui.dialog(page).waitFor({ state: 'detached' });
  await waitFor(async () => (await ui.tabs(page)).length === 1, { label: 'c.txt closed after Save', timeout: 5000 }).catch(() => {});
  t.ok(readFileSync(files[2], 'utf8').endsWith('c line 300C1'), 'Save from the prompt writes the file');
  t.eq((await ui.tabs(page)).map((x) => x.title), ['a.txt'], 'tab closed after Save');

  // Ctrl+W twice, Save in every prompt that shows: the edited text must reach the disk, never the
  // text from when the tab was opened (a second prompt used to write that over the first save).
  await ui.clickTab(page, 'a.txt');
  await ed.typeAtEnd(page, 'Q1');
  const aWant = await ed.doc(page);
  t.ok(aWant.endsWith('Q1'), 'a.txt edited before the double close');
  await page.keyboard.press('Control+w');
  await ui.dialog(page).waitFor();
  await page.keyboard.press('Control+w');
  let prompts = 0;
  for (let i = 0; i < 2; i++) {
    const shown = await ui.dialog(page).waitFor({ timeout: 1500 }).then(() => true, () => false);
    if (!shown) break;
    prompts++;
    await ui.dialogButton(page, 'Save').first().click();
    await sleep(300);
  }
  t.eq(prompts, 1, 'the second Ctrl+W while the prompt is open does not queue another prompt');
  await waitFor(async () => (await ui.tabs(page)).every((x) => x.title !== 'a.txt'), { label: 'a.txt closed', timeout: 5000 }).catch(() => {});
  t.ok((await ui.tabs(page)).every((x) => x.title !== 'a.txt'), 'a.txt closed after Save');
  t.eq(readFileSync(files[0], 'utf8'), aWant, 'a.txt on disk has the edited text after Ctrl+W twice and Save');
  t.eq(app.consoleErrors, [], 'no console errors');
}
