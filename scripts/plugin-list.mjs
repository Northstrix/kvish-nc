#!/usr/bin/env node
/* Finds the plugins that are really in plugins/ and writes plugins/_list.html from them.
 *
 * Only index.html opened as a plain file needs that page: a browser never lets a page read the folder it was opened from, so that case gets the names from the list.
 * Served over http (npm run dev, npm run serve, python -m http.server, a static host) the app lists the folder itself and ignores this file.
 * `npm run build`, `npm run plugins` and the Node dev server all do the same two steps: delete the old list, then write a new one for what is in the folder now.
 * Nobody edits it. With no plugin in the folder there is no list. It is never copied to production/ (the plugins are bundled into the app there). */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LIST = '_list.html';

/* The text of one inert data block of a plugin page, or null. Read as text: plugin code is never executed. */
export function readBlock(page, id, type) {
  const m = new RegExp(`<script\\s+type="${type}"\\s+id="${id}"\\s*>([\\s\\S]*?)</script>`, 'i').exec(page);
  return m ? m[1] : null;
}

/* A plugin is decided by its CONTENT, not by a registry: an .html file with a kv-plugin-manifest whose id is the file name.
   found = [{ id, file, page, manifest }] in the order the app uses (by id), ignored = [{ file, why }] for other .html files. */
export function findPlugins(dir) {
  const found = [], ignored = [];
  if (!fs.existsSync(dir)) return { found, ignored };
  for (const file of fs.readdirSync(dir).filter((n) => /\.html$/i.test(n) && n !== LIST).sort()) {
    try {
      const id = file.slice(0, -5);
      if (!/^[a-z][a-z0-9-]{0,23}\.html$/.test(file) || id === 'index') throw new Error('the file name must be lower-case letters, digits and dashes (24 at most)');
      const page = fs.readFileSync(path.join(dir, file), 'utf8'), text = readBlock(page, 'kv-plugin-manifest', 'application/json');
      if (text === null) throw new Error('no kv-plugin-manifest block');
      const manifest = JSON.parse(text);
      if (manifest.kvPlugin !== 1 || manifest.id !== id) throw new Error('the manifest id does not match the file name');
      found.push({ id, file, page, manifest });
    } catch (e) { ignored.push({ file, why: e.message }); }
  }
  found.sort((a, b) => (a.id < b.id ? -1 : 1));   // by id, not by file name ("crt" comes before "crt-effect", as in the app)
  return { found, ignored };
}

export function writePluginList(root, found) {
  const dir = path.join(root, 'plugins'), file = path.join(dir, LIST);
  fs.rmSync(file, { force: true });   // the old list always goes first, so a stale name can never survive
  const ids = (found || findPlugins(dir).found).map((p) => p.id);
  if (!ids.length) return ids;
  const body = '<!doctype html><meta charset="utf-8"><title>Plugin list</title>\n<!-- Generated from the files in this folder (npm run build, npm run plugins, the dev server). Only used when index.html is opened as a plain file; any server lists the folder itself. -->\n'
    + '<script>(function () { try { if (window.name === "kv-plugin-probe" && window.parent !== window) window.parent.postMessage({ kvPluginList: 1, ids: ' + JSON.stringify(ids) + ' }, "*"); } catch (e) {} })();</script>\n';
  fs.writeFileSync(file, body);
  return ids;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const ids = writePluginList(root);
  console.log(ids.length ? 'plugins/_list.html lists: ' + ids.join(', ') : 'no plugin files in plugins/');
}
