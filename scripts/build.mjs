#!/usr/bin/env node
/* Builds the PRODUCTION site from the editable source index.html.
 *
 *   npm run build                  -> production/            (static files: deploy this folder to Netlify / any static host)
 *   node scripts/build.mjs --offline   never touches the network (uses node_modules + .cache only)
 *   node scripts/build.mjs --no-fonts  keep Google Fonts on Google (skip self-hosting them)
 *
 * What it does:  index.html (source: JSX inline, Babel + Tailwind CDN at runtime, slow)  ->  production/
 *   index.html                 small head, then the loader card + app name (painted first, no dependencies), then the logo reveal, then the scripts that were in the source
 *                              head (kv-assets, plugin host) and the boot engine. Nothing render-blocking.
 *   assets/logo.*, icon-*.png  the app logo from kv-assets as real files for the tab icon / apple-touch-icon / crawlers
 *   favicon.ico                128x128 .ico made from the logo (search engines); the app itself keeps using its 512x512 base64 logo
 *   assets/plugins.<hash>.js   plugins/*.html bundled as validated-at-runtime DATA; no plugin file = an empty bundle
 *   plugins/_list.html         (in the SOURCE folder) deleted and written again from the plugins found there
 *   kvish-<version>.zip        the source code, only when a bundled plugin is under the AGPL (the app's "Download source code" button); <version> = KV_APP_VERSION
 *   assets/app.<hash>.js       the app, JSX compiled + minified (streamed/parsed off the main thread by the browser, cached forever)
 *   assets/app.<hash>.css      Tailwind CSS compiled at build time (no Tailwind CDN / in-browser compiler)
 *   assets/vendor/*.js         React, three.js, ... self-hosted (from npm, same files the CDNs serve) -> nothing third-party is needed at runtime
 *   assets/fonts/*, fonts*.css Google Fonts + the base64 fonts of the source, as real files
 *   _headers                   Netlify cache rules: hashed assets are immutable, index.html is always revalidated
 */
import { findPlugins, readBlock, writePluginList } from './plugin-list.mjs';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { sha, mkdir, vendorLib, extractDataFonts, selfHostGoogleFonts, makeFavicon } from './assets.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(root + '/');
const flag = (n) => process.argv.includes('--' + n);
const opt = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const srcFile = path.resolve(root, opt('src', 'index.html'));
const outRoot = path.resolve(root, opt('out', 'production'));
const cacheDir = path.join(root, '.cache');
const offline = flag('offline');
const log = (...a) => console.log(...a);
const t0 = Date.now();

const babel = require('@babel/core'), esbuild = require('esbuild'), postcss = require('postcss'), tailwind = require('tailwindcss');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const attr = (tag, name) => { const m = new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')', 'i').exec(tag); return m ? (m[1] ?? m[2]) : null; };
const hasAttr = (tag, name) => new RegExp('\\s' + name + '(?=[\\s=/>])', 'i').test(tag);
const jsonInScript = (o) => JSON.stringify(o, null, 1).replace(/<\//g, '<\\/');

/* ------------------------------------------------------------------ 0. which plugins are in the folder?
   Done first, so plugins/_list.html matches the folder even when a later step fails. */
const pluginDir = path.join(path.dirname(srcFile), 'plugins');
const plugins = findPlugins(pluginDir);
const hadList = fs.existsSync(path.join(pluginDir, '_list.html'));
const listed = writePluginList(path.dirname(srcFile), plugins.found);
log(`plugins/_list.html: ${hadList ? 'old list removed, ' : ''}${listed.length ? 'written for ' + listed.join(', ') : 'none written (no plugins found)'}`);
for (const p of plugins.ignored) log(`  ! plugins/${p.file} is not a plugin: ${p.why}`);

/* The source exactly as this build sees it: everything in the project except build output, installed packages, the lock file, and local files that are not
   source (git data, caches, the dev server's private keys, .env files, earlier archives). Step 6b puts these very bytes into the source archive. */
const sources = new Map();
const addSource = (from, as) => sources.set(as, { from, data: fs.readFileSync(from), date: fs.statSync(from).mtime });
(function walk(dir, rel) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const from = path.join(dir, d.name), as = rel + d.name;
    if (d.isDirectory()) { if (from !== outRoot && !/^(production|node_modules|\.git|\.cache|\.certs|\.netlify|__pycache__)$/.test(d.name)) walk(from, as + '/'); }
    else if (d.isFile() && !/^(package-lock\.json|\.env.*|\.DS_Store|Thumbs\.db|kvish.*\.zip)$|\.pyc$/i.test(d.name)) addSource(from, as);
  }
})(root, '');
addSource(srcFile, 'index.html');

/* ------------------------------------------------------------------ 1. read + split the source */
const html = fs.readFileSync(srcFile, 'utf8').replace(/\r\n?/g, '\n');
const htmlOpen = /<html([^>]*)>/i.exec(html), headOpen = /<head[^>]*>/i.exec(html), bodyOpen = /<body([^>]*)>/i.exec(html);
if (!htmlOpen || !headOpen || !bodyOpen) throw new Error('index.html must have <html>, <head> and <body> tags');
const head = html.slice(headOpen.index + headOpen[0].length, html.indexOf('</head>'));
let body = html.slice(bodyOpen.index + bodyOpen[0].length, html.lastIndexOf('</body>'));

const babelM = /<script\b[^>]*type="text\/babel"[^>]*>([\s\S]*?)<\/script>/i.exec(body);
if (!babelM) throw new Error('no <script type="text/babel"> found in the body of index.html');
const jsx = babelM[1];
if (!/KV_BOOT\s*\.\s*mounted\s*\(/.test(jsx)) throw new Error('index.html never calls window.KV_BOOT.mounted(): the production loader would never reveal the app. Restore the guarded call (see AGENTS.md, "Loader contract").');
body = body.replace(babelM[0], '').replace(/<div id="root"[^>]*>\s*<\/div>/i, '');

const keep = [], libUrls = [], fontSheets = [], heavyScripts = [], heavyStyles = []; let twConfigSrc = null, titleAt = -1, hadFontPreconnect = false, logo = null;
for (const tok of head.match(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>|<link\b[^>]*>|<meta\b[^>]*>|<title\b[^>]*>[\s\S]*?<\/title>|<base\b[^>]*>/gi) || []) {
  if (/^<script/i.test(tok)) {
    const open = tok.slice(0, tok.indexOf('>') + 1), src = attr(open, 'src');
    if (src) { if (!/babel|cdn\.tailwindcss\.com/i.test(src)) libUrls.push(src); continue; }       // Babel + Tailwind CDN are dev-only
    const inner = tok.slice(open.length, -'</script>'.length);
    if (/tailwind\.config/.test(inner)) { twConfigSrc = inner; continue; }
    if (inner.length > 256000) { heavyScripts.push({ id: attr(open, 'id') || 'inline', code: inner }); continue; }   // huge inline scripts become cacheable files; small ones (incl. kv-assets) stay inline
    const lm = /window\.KV_LOGO_SRC\s*=\s*["'](data:image\/([a-z0-9+.-]+);base64,([A-Za-z0-9+/=]+))["']/i.exec(inner);
    if (lm) logo = { mime: lm[2].toLowerCase(), bytes: Buffer.from(lm[3], 'base64') };
  } else if (/^<style/i.test(tok)) {
    const open = tok.slice(0, tok.indexOf('>') + 1), inner = tok.slice(open.length, -'</style>'.length);
    if (inner.length > 20000 || (/@font-face/i.test(inner) && /url\(\s*["']?data:/i.test(inner))) { heavyStyles.push({ id: attr(open, 'id') || 'style' + heavyStyles.length, css: inner }); continue; }
  } else if (/^<link/i.test(tok)) {
    const href = attr(tok, 'href') || '';
    if (/stylesheet/i.test(attr(tok, 'rel') || '') && /fonts\.googleapis\.com\/css2/.test(href)) { fontSheets.push({ href, critical: hasAttr(tok, 'data-kv-critical') }); continue; }
    if (/preconnect/i.test(attr(tok, 'rel') || '') && /fonts\.(googleapis|gstatic)\.com/.test(href)) { hadFontPreconnect = true; continue; }
  }
  if (/^<title/i.test(tok)) titleAt = keep.length;
  keep.push(tok);
}
if (fontSheets.length && !fontSheets.some((f) => f.critical)) fontSheets[0].critical = true;   // no data-kv-critical anywhere -> the first sheet (UI fonts) gates the reveal
log(`source: ${(html.length / 1048576).toFixed(2)} MB | ${libUrls.length} libraries, ${fontSheets.length} Google font sheets, ${heavyStyles.length} embedded font blocks, JSX ${(jsx.length / 1048576).toFixed(2)} MB`);

/* ------------------------------------------------------------------ 2. output folder */
fs.rmSync(outRoot, { recursive: true, force: true });
const A = path.join(outRoot, 'assets'); mkdir(A);
const sizes = []; const emit = (name, data) => { fs.writeFileSync(path.join(A, name), data); sizes.push([`assets/${name}`, Buffer.byteLength(data)]); return 'assets/' + name; };

/* ------------------------------------------------------------------ 3. libraries (self-hosted) */
const libsMeta = JSON.parse(read('loader', 'libs.json'));
const scripts = [];
for (const url of libUrls) {
  const meta = libsMeta.find((m) => new RegExp(m.match, 'i').test(url));
  const name = meta?.name || path.basename(new URL(url).pathname) || url;
  try {
    const r = await vendorLib({ root, url, meta, outDir: A, cacheDir, offline, log });
    scripts.push({ id: 'lib-' + scripts.length, name, src: 'assets/' + r.file, ...(meta?.global ? { global: meta.global } : {}) });
    log(`  lib  ${name.padEnd(14)} ${(r.size / 1024).toFixed(0).padStart(5)} KB  (${r.from})`);
  } catch (e) {
    log(`  ! ${name}: could not self-host (${e.message}); the page will load it from ${url}`);
    scripts.push({ id: 'lib-' + scripts.length, name, src: url, ...(meta?.global ? { global: meta.global } : {}) });
  }
}
for (const hs of heavyScripts) {                         // e.g. kv-assets: logo/namer data URIs. Runs before the app, in order.
  const src = emit(`${hs.id}.${sha(hs.code)}.js`, hs.code); scripts.push({ id: 'inline-' + hs.id, name: hs.id, src });
}

/* ------------------------------------------------------------------ 3b. plugins/*.html -> bundled into the app as data.
   A plugin is one html file in plugins/ and its file name is its id. Its inert data blocks (manifest, shader, attribution, localization strings) are read as TEXT, never executed,
   and inlined as window.KV_PLUGINS_BUNDLED, which index.html's plugin host validates again at runtime. A plugin that cannot be read is skipped with a warning.
   No size or count limits here: the app's host has none, and a plugin that works in development must work in production. */
// Strings are read the forgiving way (// comments and a trailing comma are fine: the file is meant to be edited by hand)
const looseJson = (text) => {
  try { return JSON.parse(text); } catch { /* forgiving reading */ }
  let o = '', i = 0, str = false; const n = text.length;
  while (i < n) { const c = text[i]; if (str) { o += c; if (c === '\\') { o += text[i + 1] || ''; i += 2; continue; } if (c === '"') str = false; i++; continue; } if (c === '"') { str = true; o += c; i++; continue; }
    if (c === '/' && text[i + 1] === '/') { while (i < n && text[i] !== '\n') i++; continue; } if (c === '/' && text[i + 1] === '*') { i += 2; while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++; i += 2; continue; } o += c; i++; }
  let r = '', j = 0; str = false;
  while (j < o.length) { const c = o[j]; if (str) { r += c; if (c === '\\') { r += o[j + 1] || ''; j += 2; continue; } if (c === '"') str = false; j++; continue; } if (c === '"') { str = true; r += c; j++; continue; }
    if (c === ',') { let k = j + 1; while (k < o.length && /\s/.test(o[k])) k++; if (o[k] === '}' || o[k] === ']') { j++; continue; } } r += c; j++; }
  return JSON.parse(r);
};
const bundledPlugins = {}, pluginPages = [], editorFor = new Map();
for (const { id, file: f, page, manifest } of plugins.found) {
  try {
    const optional = (block, type) => readBlock(page, block, type) ?? '';   // a plugin only has the blocks of the slots it fills
    const shader = optional('kv-plugin-shader', 'text/plain'), attribution = optional('kv-plugin-attribution', 'text/plain');
    // several post effects in one plugin: { effectKey: "shader text", ... }
    const shaders = (() => { const raw = optional('kv-plugin-shaders', 'application/json'); if (!raw.trim()) return {}; try { const o = JSON.parse(raw); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch (e) { throw new Error('kv-plugin-shaders could not be read (' + e.message + ')'); } })();
    const locales = (() => { try { const raw = optional('kv-plugin-locales', 'application/json'); return (raw.trim() && looseJson(raw)) || {}; } catch (e) { log(`  WARNING: plugins/${f}: kv-plugin-locales could not be read (${e.message}); its strings stay in English`); return {}; } })();
    bundledPlugins[id] = { manifest, shader, shaders, attribution, locales };
    if (manifest.editor && typeof manifest.editor === 'object') pluginPages.push(f);   // a plugin that opens as a page of its own (an editor slot) is deployed next to the app
    const effects = Array.isArray(manifest.postEffects) ? manifest.postEffects : manifest.postEffect ? [manifest.postEffect] : [];
    log(`  plugin ${id}  ${((shader.length + JSON.stringify(shaders).length + attribution.length + JSON.stringify(manifest).length) / 1024).toFixed(0)} KB  ${effects.length} effect(s)${effects.length ? ` named ${id}-*` : ''}  ${Object.keys(locales).length} language(s)  (${manifest.license || 'no license declared: the app will refuse it'})  bundled from plugins/${f}`);
    const type = manifest.editor && manifest.editor.contentType;   // one editor per content type: the app takes the first by id
    if (type && editorFor.has(type)) log(`  WARNING: plugins/${f}: ${type} already has an editor (plugins/${editorFor.get(type)}.html), so this one is not used`);
    else if (type) editorFor.set(type, id);
  } catch (e) { log(`  ! plugins/${f} skipped: ${e.message}`); }
}
{ const code = 'window.KV_PLUGINS_BUNDLED=' + JSON.stringify(bundledPlugins) + ';'; scripts.push({ id: 'inline-plugins', name: 'plugins', src: emit(`plugins.${sha(code)}.js`, code) }); }   // always present: {} tells the host not to probe for files

/* ------------------------------------------------------------------ 4. app code + Tailwind CSS */
let js = babel.transformSync(jsx, { presets: [[require.resolve('@babel/preset-react'), { runtime: 'classic' }]], sourceType: 'script', comments: false, compact: false, configFile: false, babelrc: false }).code;
js = esbuild.transformSync(js, { minifyWhitespace: true, minifySyntax: true, legalComments: 'none', target: 'es2020' }).code;   // never renames identifiers
new vm.Script(js);                                                                                                         // syntax gate
const appSrc = emit(`app.${sha(js)}.js`, js);
if (!twConfigSrc) throw new Error('tailwind.config script not found in the head of index.html');
const twCfg = new Function('tailwind', twConfigSrc + '; return tailwind.config;')({});
const twRes = await postcss([tailwind({ ...twCfg, content: [{ raw: html, extension: 'html' }] })]).process('@tailwind base;@tailwind components;@tailwind utilities;', { from: undefined });
const twCss = esbuild.transformSync(twRes.css, { loader: 'css', minify: true }).code;
const styles = [{ id: 'css-app', href: emit(`app.${sha(twCss)}.css`, twCss), critical: true, required: true }];
log(`  app  ${(js.length / 1024).toFixed(0)} KB js | tailwind ${(twCss.length / 1024).toFixed(0)} KB css`);

/* ------------------------------------------------------------------ 5. fonts */
const fontDescs = (hrefs) => [...new Set(hrefs.flatMap((h) => [...new URL(h).searchParams.getAll('family')].map((f) => `400 1em "${f.split(':')[0].replace(/\+/g, ' ')}"`)))];
if (heavyStyles.length) {
  const css = heavyStyles.map((s) => extractDataFonts(s.css, s.id.replace(/^kv-/, ''), A)).map((r) => r.css).join('\n');
  styles.push({ id: 'css-fonts-local', href: emit(`fonts-local.${sha(css)}.css`, css), critical: true });
}
const critSheets = fontSheets.filter((s) => s.critical), lazySheets = fontSheets.filter((s) => !s.critical);
let fontsSelfHosted = false;
if (fontSheets.length && !flag('no-fonts')) {
  try {
    const r = await selfHostGoogleFonts({ hrefs: fontSheets.map((s) => s.href), outDir: A, cacheDir, offline, log });
    const core = critSheets.map((s) => r.css[s.href]).join('\n'), more = lazySheets.map((s) => r.css[s.href]).join('\n');
    if (core) styles.push({ id: 'css-fonts-core', href: emit(`fonts-core.${sha(core)}.css`, core), critical: true, fonts: fontDescs(critSheets.map((s) => s.href)) });
    if (more) styles.push({ id: 'css-fonts-more', href: emit(`fonts-more.${sha(more)}.css`, more), critical: false });
    fontsSelfHosted = true;
  } catch (e) { log(`  ! Google Fonts could not be self-hosted (${e.message}) - keeping them on fonts.googleapis.com (lazy, non-blocking)`); }
}
if (!fontsSelfHosted) for (const s of fontSheets) styles.push({ id: 'gf-' + styles.length, href: s.href, critical: s.critical, ...(s.critical ? { fonts: fontDescs([s.href]) } : {}) });

/* ------------------------------------------------------------------ 5b. icons: real files for the tab icon / touch icon / crawlers.
   The inline kv-assets script still swaps the data URIs in at runtime (same image); these static hrefs are what bots and the first paint see. */
const iconHref = {};
if (logo) {
  const ext = { jpeg: 'jpg', 'svg+xml': 'svg' }[logo.mime] || logo.mime;
  iconHref.logo = emit(`logo.${sha(logo.bytes)}.${ext}`, logo.bytes);
  try {
    const sharp = require('sharp');                                   // optional dependency
    const png = (n) => sharp(logo.bytes).resize(n, n, { fit: 'cover' }).png({ compressionLevel: 9 }).toBuffer();
    const [p192, p180] = [await png(192), await png(180)];
    iconHref.icon = emit(`icon-192.${sha(p192)}.png`, p192); iconHref.icon_type = 'image/png';
    iconHref.touch = emit(`apple-touch-icon.${sha(p180)}.png`, p180);
    const ico = await makeFavicon(sharp, logo.bytes, 128);              // favicon.ico (128x128) for search engines; the app keeps using its 512x512 logo
    fs.writeFileSync(path.join(outRoot, 'favicon.ico'), ico); iconHref.ico = 'favicon.ico';
  } catch (e) { log(`  ! sharp not available (${String(e.message).split('\n')[0]}): tab icon falls back to the WebP file, no PNG touch icon (npm i sharp)`); iconHref.icon = iconHref.logo; iconHref.icon_type = 'image/' + ext; }
  if (iconHref.ico) keep.push('<link rel="icon" type="image/x-icon" sizes="128x128" href="favicon.ico">', '<link rel="shortcut icon" type="image/x-icon" href="favicon.ico">');
  const setHref = (tok, href, type) => tok.replace(/\s(href|type)\s*=\s*("[^"]*"|'[^']*')/gi, '').replace(/<link/i, `<link${type ? ` type="${type}"` : ''} href="${href}"`);
  keep.forEach((tok, i) => {
    if (!/^<link/i.test(tok)) return;
    if (/\sid\s*=\s*["']kv-icon["']/i.test(tok)) keep[i] = setHref(tok, iconHref.icon, iconHref.icon_type);
    else if (iconHref.touch && /\sid\s*=\s*["']kv-touch-icon["']/i.test(tok)) keep[i] = setHref(tok, iconHref.touch);
  });
} else log('  ! no window.KV_LOGO_SRC data URI found in the head of index.html: the loader shows the app name alone and no icon files are written');

/* ------------------------------------------------------------------ 6. index.html (loader inlined)
   Order matters: the card and the app name come before everything heavy, so they are painted while the rest is still arriving. */
keep.forEach((tok, i) => { if (/^<meta[^>]+Content-Security-Policy/i.test(tok)) keep[i] = tok.replace(/\s+https:\/\/cdn\.tailwindcss\.com/g, ''); });   // Tailwind CDN is dev-only
const stripHead = (code) => code.replace(/^\s*\/\*[\s\S]*?\*\/\s*/, '');                                                       // drop the leading documentation comment (maintainer docs live in AGENTS.md / loader/*.js, not in production)
const manifest = stripHead(read('loader', 'manifest.js')).replace('/*SCRIPTS*/[]', jsonInScript(scripts)).replace('/*STYLES*/[]', jsonInScript(styles)).replace('/*APP*/{}', jsonInScript({ src: appSrc }));
const minify = (code) => esbuild.transformSync(code, { minifyWhitespace: true, minifySyntax: true, legalComments: 'none', target: 'es2020' }).code;   // never renames identifiers
const micro = read('loader', 'micro.js');                                                     // language + show the card
const logoJs = minify(read('loader', 'glass.js') + '\n' + read('loader', 'logo.js'));         // logo: wait for the file, slide the name, liquid reveal
const boot = stripHead(read('loader', 'boot.js')).replace('__STARS__', () => read('loader', 'stars.js'));
if (/<\/script/i.test(boot + manifest + micro + logoJs)) throw new Error('"</script" inside loader code');
const loaderHtml = read('loader', 'loader.html').trim().replace(' src="__KV_LOGO__"', () => (iconHref.logo ? ` src="${iconHref.logo}"` : ''));
const loaderCss = `<style id="kv-ld-css">${read('loader', 'loader.css').trim()}</style>`;
if (titleAt >= 0) keep.splice(titleAt + 1, 0, loaderCss); else keep.push(loaderCss);
if (hadFontPreconnect && !fontsSelfHosted) keep.push('<link rel="preconnect" href="https://fonts.googleapis.com">', '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>');
const hOpen = /\sclass\s*=\s*"([^"]*)"/i.test(htmlOpen[1]) ? htmlOpen[1].replace(/(\sclass\s*=\s*")([^"]*)"/i, '$1$2 kv-boot"') : htmlOpen[1] + ' class="kv-boot"';
// executable inline scripts of the source head (kv-assets with its base64 logo, the plugin host) run just after the loader instead of delaying it
const isScript = (tok) => /^<script/i.test(tok) && !/\stype\s*=\s*["'](?!text\/javascript|module)/i.test(tok.slice(0, tok.indexOf('>') + 1));
const headTags = keep.filter((tok) => !isScript(tok)), lateScripts = keep.filter(isScript);
const out = [
  '<!DOCTYPE html>', `<html${hOpen}>`, '<head>', headTags.join('\n    '),
  '<script id="kv-ld-i18n">' + stripHead(read('loader', 'i18n.js')) + '</script>',
  '<script id="kv-boot-manifest">' + manifest + '</script>', '</head>', `<body${bodyOpen[1]}>`,
  loaderHtml,
  '<script>' + micro + '</script>',
  '<script id="kv-ld-logo">' + logoJs + '</script>',
  ...lateScripts,
  '<div id="root" inert></div>',
  '<script id="kv-boot">' + boot + '</script>', body.trim(), '</body>', '</html>', ''
].join('\n');
fs.writeFileSync(path.join(outRoot, 'index.html'), out);
if (pluginPages.length) { fs.mkdirSync(path.join(outRoot, 'plugins'), { recursive: true }); pluginPages.forEach((f) => fs.copyFileSync(path.join(pluginDir, f), path.join(outRoot, 'plugins', f))); }

/* ------------------------------------------------------------------ 6b. source archive.
   With a plugin under the AGPL the app offers "Download source code" (same test as in index.html): kvish-<version>.zip next to index.html,
   holding the sources this very build was made from (step 0), at the maximum deflate level. */
let sourceZip = '';
if (Object.values(bundledPlugins).some((p) => /(^|[\s(])AGPL-/i.test(String(p.manifest.license || '')))) {
  const version = (/\bKV_APP_VERSION\s*=\s*(['"])([0-9A-Za-z][0-9A-Za-z._+-]*)\1/.exec(html) || [])[2];   // the app names the download from the same constant
  if (!version) throw new Error(`KV_APP_VERSION was not found in ${path.basename(srcFile)}; the source archive is named after it`);
  const changed = [...sources].filter(([, f]) => { try { return !fs.readFileSync(f.from).equals(f.data); } catch { return true; } }).map(([as]) => as);
  if (changed.length) throw new Error(`source files changed during the build, run it again: ${changed.join(', ')}`);
  const JSZip = require('jszip'), zip = new JSZip(), name = `kvish-${version}`;
  for (const [as, f] of sources) zip.file(`${name}/${as}`, f.data, { date: f.date, createFolders: false });
  const data = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 }, platform: 'UNIX' });
  sourceZip = `${name}.zip`;
  fs.writeFileSync(path.join(outRoot, sourceZip), data);
  log(`  source ${sourceZip}  ${(data.length / 1048576).toFixed(2)} MB  (${sources.size} files, offered by the app because of an AGPL plugin)`);
}
fs.writeFileSync(path.join(outRoot, '_headers'), `# Netlify: hashed files never change, the page itself is always revalidated\n/\n  Cache-Control: no-cache\n/index.html\n  Cache-Control: no-cache\n/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n/favicon.ico\n  Cache-Control: public, max-age=86400\n${sourceZip ? `/${sourceZip}\n  Cache-Control: no-cache\n` : ''}`);

/* ------------------------------------------------------------------ 7. report + self-check */
for (const s of [...scripts, ...styles, { src: appSrc }]) { const f = s.src || s.href; if (!/^https?:/.test(f) && !fs.existsSync(path.join(outRoot, f))) throw new Error('manifest points to a missing file: ' + f); }
const total = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).reduce((n, d) => n + fs.statSync(path.join(d.parentPath ?? d.path, d.name)).size, 0);
log(`\nproduction/index.html ${(Buffer.byteLength(out) / 1024).toFixed(0)} KB (gzip ${(zlib.gzipSync(out).length / 1024).toFixed(0)} KB) | whole site ${(total(outRoot) / 1048576).toFixed(1)} MB | built in ${((Date.now() - t0) / 1000).toFixed(1)} s -> ${path.relative(process.cwd(), outRoot) || '.'}/`);
