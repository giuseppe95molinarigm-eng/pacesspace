// Builds the delivery PDFs from the manuscript and the templates.
//   npm install && npm run build
// Set CHROMIUM_PATH if Playwright cannot find a Chromium on its own.
//
// The whole book is laid out as one document, so every page number is real (front matter,
// 50 state chapters, back matter), then split into the files the client reviews:
//   output/00_Front_Matter.pdf        pages 1–11 (title, copyright, dedication, contents, notes, map)
//   output/states/NN_<State>.pdf      one file per state chapter
//   output/99_Back_Matter.pdf         closing essay, menus, allergen guide, recipe index, about the author
//   output/Made_in_the_USA_Complete.pdf  the whole book at trim size (not committed: too large for git)
//   output/Made_in_the_USA_KDP_Hardcover_Interior.pdf  the same with 0.125in bleed for KDP print
//   output/states/INDEX.md            page ranges and open points
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';
import { execFileSync } from 'node:child_process';

import * as frontMatter from '../src/content/front-matter.mjs';
import { readManuscript, readBackMatter, styleText } from './manuscript.mjs';
import { fixBackMatter } from './backmatter.mjs';
import { stateFooter } from '../src/components.mjs';
import {
  coverPage, copyrightPage, tocPage, welcomePage, temperaturesPage, stateChapter, dishIllustrations,
} from '../src/pages.mjs';
import {
  dedicationPage, notesFlow, mapSpread, backMatterFlows, indexFlows, aboutPage,
} from '../src/matter.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'output');
const MANUSCRIPT = path.join(root, 'manuscript/Made_in_the_USA_BASE.docx');
// TRIM=8.5x11 builds only the 8.5 x 11 paperback interior (the client's paperback is locked to
// that trim on KDP): the same 594pt design pages, 18pt wider on the outside edge.
const WIDE = process.env.TRIM === '8.5x11';
const FIRST_STATE_FOLIO = 12; // pages 10–11 are the culinary map spread; Alabama's hero is a left page

const { chapters, skipped } = await readManuscript(MANUSCRIPT);
const fm = { ...frontMatter };
const back = fixBackMatter(await readBackMatter(MANUSCRIPT), chapters);
// Book-wide style (closed em dashes, ranges kept on one line) on the front-matter text too.
const styled = (v) => (typeof v === 'string' ? styleText(v) : Array.isArray(v) ? v.map(styled)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, styled(x)])) : v);
for (const k of ['copyright', 'dedication', 'notes', 'map', 'welcome', 'temperatures']) fm[k] = styled(fm[k]);


// Asset paths in the templates are relative to the repo root, hence the <base>.
function html({ title, body }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<base href="${pathToFileURL(root + '/').href}"><link rel="stylesheet" href="src/styles/book.css"></head>
<body data-first-folio="1"${WIDE ? ' class="wide"' : ''}>
<template id="footer-shell">${stateFooter('')}</template>
${body}</body></html>`;
}

if (!WIDE) for (const old of ['previews', 'states', 'ready']) await rm(path.join(out, old), { recursive: true, force: true });
for (const old of ['01_General_Pages_Corrected.pdf', '00_Internal_Proof_with_markers.pdf']) await rm(path.join(out, old), { force: true });
await mkdir(path.join(out, 'states'), { recursive: true });
await mkdir(path.join(root, 'dist'), { recursive: true });

const executablePath = process.env.CHROMIUM_PATH
  || ['/opt/pw-browsers/chromium-1243/chrome-linux64/chrome', '/opt/pw-browsers/chromium-1194/chrome-linux/chrome'].find((p) => existsSync(p));
const browser = await chromium.launch(executablePath ? { executablePath } : {});
const page = await browser.newPage({ deviceScaleFactor: 1.5 });
page.setDefaultTimeout(0); // the whole book with full-resolution photos takes a while to load
const paginate = await readFile(path.join(root, 'src/paginate.js'), 'utf8');

// Contents: front sections, the 50 states, back matter — two balanced columns.
const tocRows = [
  ['Welcome to Our Place', 'section:welcome'], ['Notes from the Kitchen', 'section:notes-1'], ['Our Culinary Map', 'section:map'],
  ...chapters.map((c) => [c.name, `state:${c.slug}`]),
  ['The Table We Set Together', 'section:table'], ['Menus for the Occasion', 'section:menus'],
  ['A Guide to Allergens', 'section:allergens'], ['Recipe Index', 'section:recipe-index'],
  ['About the Author', 'section:about'],
];
const half = Math.ceil(tocRows.length / 2);
const toc = { left: tocRows.slice(0, half), right: tocRows.slice(half) };

const front = [
  coverPage(fm.cover), copyrightPage(fm.copyright), dedicationPage(fm.dedication), tocPage(toc),
  welcomePage(fm.welcome),
  ...fm.notes.map((n, i) => notesFlow(n, `notes-${i + 1}`)),
  temperaturesPage(fm.temperatures),
  mapSpread(fm.map, chapters),
].join('\n');
const states = chapters.map((c) => stateChapter(c)).join('\n');
// Acknowledgments removed (v2.1 #323); About the Author is the last page (v2.2).
const backMatter = [...backMatterFlows(back, chapters), ...indexFlows(chapters), aboutPage(fm.about, styleText)].join('\n');

const htmlPath = path.join(root, 'dist', 'book.html');
await writeFile(htmlPath, html({ title: 'Made in the USA: A Plate for Every State', body: front + states + backMatter }));
await page.goto(pathToFileURL(htmlPath).href, { waitUntil: 'load' });
await page.evaluate(() => document.fonts.ready);
await page.addScriptTag({ content: paginate });
const layout = await page.evaluate(() => window.__layout);

// Photos cut to their frames (client, v2.1 #298): the browser crops photos with object-fit, but the
// PDF would still hold each whole image, reaching past the margins (and across the gutter on a
// spread). Each photo is replaced by exactly the part that shows, so it sits on the text margins.
const crops = await page.evaluate(() => [...document.querySelectorAll('section.page figure img')].map((img, k) => {
  const f = img.closest('figure').getBoundingClientRect();
  const r = img.getBoundingClientRect();
  const s = Math.max(r.width / img.naturalWidth, r.height / img.naturalHeight); // object-fit: cover
  const x0 = r.left + (r.width - img.naturalWidth * s) / 2;
  const y0 = r.top + (r.height - img.naturalHeight * s) / 2;
  img.dataset.crop = k;
  return { k, src: decodeURI(new URL(img.src).pathname), crop: [(f.left - x0) / s, (f.top - y0) / s, f.width / s, f.height / s] };
}));
await mkdir(path.join(root, 'dist', 'crops'), { recursive: true });
const jobs = crops.map((c) => ({ ...c, out: path.join(root, 'dist', 'crops', `${c.k}.jpg`) }));
await writeFile(path.join(root, 'dist', 'crops.json'), JSON.stringify(jobs));
execFileSync('python3', [path.join(root, 'build/crop_images.py'), path.join(root, 'dist', 'crops.json')], { stdio: 'inherit' });
await page.evaluate((files) => Promise.all(files.map(({ k, url }) => new Promise((done) => {
  const img = document.querySelector(`img[data-crop="${k}"]`);
  img.onload = done; img.onerror = done;
  img.setAttribute('style', 'width:100%;height:100%;margin:0;max-width:none;object-fit:fill;display:block');
  img.src = url;
}))), jobs.map((j) => ({ k: j.k, url: pathToFileURL(j.out).href })));
const bookBytes = await page.pdf({ preferCSSPageSize: true, printBackground: true });
if (process.env.PREVIEWS) {
  await rm(path.join(out, 'previews'), { recursive: true, force: true });
  await mkdir(path.join(out, 'previews'), { recursive: true });
  const sections = await page.$$('section.page');
  for (let i = 0; i < sections.length; i++) {
    await sections[i].screenshot({ path: path.join(out, 'previews', `p${String(i + 1).padStart(3, '0')}.jpg`), type: 'jpeg', quality: 80 });
  }
}

// Print version for Amazon KDP (v2.3 #390): 8.375 × 11.25 in pages, i.e. 0.125in bleed on the
// top, bottom and outside edge (KDP adds no bleed on the binding side). Each page sits in a
// larger sheet; real artwork fills the bleed: page backgrounds (hero and closer navy), footer
// bands, story flags and the photo spreads, which were laid out 9pt past the trim from the start.
await page.evaluate((width) => {
  document.body.classList.add('bleed');
  const size = document.createElement('style');
  size.textContent = `@page { size: ${width}in 11.25in; margin: 0; }`;
  document.head.appendChild(size);
  for (const sec of document.querySelectorAll('section.page')) {
    const sheet = document.createElement('div');
    sheet.className = `sheet ${sec.classList.contains('verso') ? 'verso' : 'recto'}`;
    sheet.style.background = getComputedStyle(sec).backgroundColor;
    sec.before(sheet);
    sheet.appendChild(sec);
  }
}, WIDE ? 8.625 : 8.375);
const printBytes = await page.pdf({ preferCSSPageSize: true, printBackground: true });
await browser.close();
await rm(path.join(root, 'dist'), { recursive: true, force: true });
if (WIDE) {
  const file = path.join(out, 'Made_in_the_USA_KDP_Paperback_8.5x11_Interior.pdf');
  await writeFile(file, printBytes);
  execFileSync('python3', [path.join(root, 'build/trimbox.py'), file, '621'], { stdio: 'inherit' });
  process.exit(0);
}
await writeFile(path.join(out, 'Made_in_the_USA_KDP_Hardcover_Interior.pdf'), printBytes);
execFileSync('python3', [path.join(root, 'build/trimbox.py'), path.join(out, 'Made_in_the_USA_KDP_Hardcover_Interior.pdf')], { stdio: 'inherit' });
// Paperback and hardcover share the interior (same trim, bleed and margins; both ISBNs on the copyright page).
await writeFile(path.join(out, 'Made_in_the_USA_KDP_Paperback_Interior.pdf'), await readFile(path.join(out, 'Made_in_the_USA_KDP_Hardcover_Interior.pdf')));

const book = await PDFDocument.load(bookBytes);
const total = book.getPageCount();
await writeFile(path.join(out, 'Made_in_the_USA_Complete.pdf'), bookBytes);

// The front matter must end on the map spread, so Alabama's hero lands on page 12 (left page).
const alabama = layout.states.alabama.first;
if (alabama !== FIRST_STATE_FOLIO) console.warn(`! Alabama starts on page ${alabama}, expected ${FIRST_STATE_FOLIO}: check the front matter length`);

async function extract(file, first, last, title) {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  const idx = Array.from({ length: last - first + 1 }, (_, k) => first - 1 + k);
  (await doc.copyPages(book, idx)).forEach((p) => doc.addPage(p));
  await writeFile(file, await doc.save());
}

await extract(path.join(out, '00_Front_Matter.pdf'), 1, alabama - 1, 'Made in the USA — Front matter');
const index = [];
for (const [i, c] of chapters.entries()) {
  const L = layout.states[c.slug];
  const file = `${String(i + 1).padStart(2, '0')}_${c.name.replace(/ /g, '_')}.pdf`;
  await extract(path.join(out, 'states', file), L.first, L.last, `Made in the USA — ${c.name}`);
  index.push({ file, c, L });
}
const backFirst = layout.states.wyoming.last + 1;
await extract(path.join(out, '99_Back_Matter.pdf'), backFirst, total, 'Made in the USA — Back matter');
console.log(`✓ ${total} pages: front 1–${alabama - 1}, states ${alabama}–${backFirst - 1}, back matter ${backFirst}–${total}`);

// Index of the state files, with what is still open.
const has = (c, n) => ['jpg', 'jpeg', 'png', 'webp'].some((e) => existsSync(path.join(root, `assets/img/states/${c.slug}/${n}.${e}`)));
const rows = index.map(({ file, c, L }) => {
  const counts = L.pages.reduce((m, r) => ((m[r] = (m[r] || 0) + 1), m), {});
  const images = has(c, 'hero') && dishIllustrations(c).every((_, k) => has(c, `dish-${k + 1}`)) ? '✓' : 'missing';
  const count = L.last - L.first + 1;
  return `| ${file} | ${L.first}–${L.last} | ${count}${count % 2 ? ' ⚠ odd' : ''} | ${counts.story || 0} / ${counts.recipe || 0} / ${counts.food || 0} / ${counts.closing || 0} | ${images} |`;
});
const odd = index.filter(({ L }) => (L.last - L.first + 1) % 2 || L.first % 2);
const notes = [
  ...odd.map(({ c }) => `- ${c.name}: hero page not on a left-hand page or odd page count`),
  ...layout.unresolved.map((u) => `- Unresolved reference — ${u}`),
  ...skipped.map((s) => `- Text in the manuscript not printed (${s.state}): "${s.text.slice(0, 160)}${s.text.length > 160 ? '…' : ''}"`),
];
const sections = Object.entries(layout.sections).map(([k, v]) => `| ${k} | ${v[0]}${v.length > 1 ? `–${v[v.length - 1]}` : ''} |`);
await writeFile(path.join(out, 'states', 'INDEX.md'), `# Made in the USA — page map

Generated from \`manuscript/Made_in_the_USA_BASE.docx\`. One continuous book of ${total} pages.

| Section | Pages |
|---|---|
${sections.join('\n')}

| File | Pages | Count | Story / recipe / photo / closing pages | Images |
|---|---|---|---|---|
${rows.join('\n')}

## To check
${notes.join('\n') || '- nothing'}
`);
console.log(notes.length ? `! ${notes.length} points to check in output/states/INDEX.md` : '✓ nothing to check');
