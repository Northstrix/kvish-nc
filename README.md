# Kvish NC

A non-commercial edition of a bit unorthodox graphic design tool.

![Alt Preview N1](https://github.com/Northstrix/kvish-nc/blob/main/preview-1.webp?raw=true)
![Alt Preview N2](https://github.com/Northstrix/kvish-nc/blob/main/preview-2.webp?raw=true)

Photo by [Sepehr Samavati](https://unsplash.com/@sepehrsamavati?utm_source=unsplash&utm_medium=referral&utm_content=creditCopyText) on [Unsplash](https://unsplash.com/photos/a-close-up-of-a-flower-with-a-blurry-background-pItZQNGp8dA?utm_source=unsplash&utm_medium=referral&utm_content=creditCopyText)

The app is fully localized into:

✅ English (United States)

✅ Hebrew (Israel)

✅ Italian (Italy)

✅ Spanish (Latin America)

✅ Japanese (Japan)

✅ German (Hochdeutsch)

## Licensing & Modifications

Most of this application is distributed under the [**MIT License**](https://github.com/Northstrix/kvish-nc/blob/main/LICENSE). Exceptions apply to a substantial portion of the shaders and two post-processing effects, which fall under the **CC BY-NC-SA** license (versions 3.0 and 4.0, depending on the source work) either as original works or as adaptations and combinations incorporating code from such works.

### Shader Modifications

Changes have been made to the original works, at the very least to the extent necessary to adapt them to function within this application. Many shaders have been further adapted or altered in one or more of the following ways:

* Derived from, remixed from, or created by combining existing CC BY-NC-SA shaders.
* Built from MIT-licensed shaders that were then combined or altered using code from at least one CC BY-NC-SA shader, changing their logic, behavior, and appearance.

Because many bundled shaders are modified and/or combined works, per-item modification logs are omitted here. Third-party shaders are credited with source, author, and license information in the **Attribution & Third-party licenses** section above, ordered roughly by appearance on the **Shaders** tab and within the **Shader** canvas component.

### Post-Processing Effects

Two post-processing effects built using code from **CC BY-NC-SA 4.0** sources are listed below:

* **Satellite Grid**
* **Digital Imprints**

Their sources are the following shaders, each licensed under **CC BY-NC-SA 4.0**:

* [KuKo #356](https://www.shadertoy.com/view/scBSzz) by [kukovisuals](https://www.shadertoy.com/user/kukovisuals)
* [KuKo #355](https://www.shadertoy.com/view/7csSDl) by [kukovisuals](https://www.shadertoy.com/user/kukovisuals)

> Any derivative work incorporating CC BY-NC-SA material remains subject to the CC BY-NC-SA terms. Inclusion of CC BY-NC-SA material restricts commercial use of combined builds.

---

## Obtaining a Commercial-Friendly (MIT-Only) Build

The restriction on commercial usage of this tool comes from the bundled **CC BY-NC-SA** materials rather than the **MIT License** that covers the rest of the application.

Because most shaders in the shaders section are either CC BY-NC-SA shaders or MIT-licensed shaders modified with CC BY-NC-SA code—along with two post-processing effects—the cleanest way to obtain a pure MIT version suitable for commercial use is to:

1. Remove all shaders present in the app, except for the one used in the standalone component called **Stars** (which was derived from the following MIT-licensed project: [studded torus knot](https://codepen.io/cantelope/pen/qBGxmbK) by [Scott R McGann](https://codepen.io/cantelope)).
2. Remove the two listed post-processing effects (**Satellite Grid** and **Digital Imprints**).

Without those components, you are left with MIT-licensed code and MIT-compatible code licensed under other terms adapted for use in this application.

### Edge Cases & Post-Processing Cleanup

- **Noise post effect:** Uses hash functions from [Hash without Sine](https://www.shadertoy.com/view/4djSRW) by [Dave_Hoskins](https://www.shadertoy.com/user/Dave_Hoskins) taken from the `Common` tab, which carries an **MIT License** notice, while the Shadertoy entry indicates the project itself is licensed under **CC BY-NC-SA 4.0**. Because the `Common` tab explicitly carries an MIT notice, these hash functions were omitted from the CC BY-NC-SA modification notice on the premise that they are governed by the MIT License rather than falling under the category of "CC BY-NC-SA Licensed Material"; however, the conflicting project-level **CC BY-NC-SA 4.0** label creates licensing ambiguity. To avoid edge-case risk—especially for commercial or MIT-only builds—consider having an AI assistant remove the parts of the **Noise** post effect that use these hash functions, replace them with unambiguously MIT-licensed or custom-written code, or remove the effect altogether.
- **Trace CC BY-NC-SA code:** Consider having an AI assistant verify that every line of CC BY-NC-SA code and its derivatives is removed from all post-processing effects, as some may contain unintentionally integrated trace amounts. The rest of the app consists entirely of MIT-licensed and MIT-compatible code.

### Building After Cleanup

Once you remove those non-commercial components, generate the production bundle (outputting to `production/`) by running:

```bash
npm run build
```

Running from the editable source (`index.html`) in development mode instead of building the production bundle still works, but omits the production loader (`kv-boot` / loader screen) and increases initial load time because JSX, Tailwind CSS, and dependencies are handled on the fly in the browser rather than pre-compiled and bundled.

You might also want to remove the "nc" part of the app name once you're done removing the CC BY-NC-SA-covered code, to avoid confusion.

## Two ways to run it

- **Development: `index.html`.** It is the whole app in one file. Put it in any folder (alone, nothing else needed) and open it in a browser. It needs internet for the CDN libraries and compiles in the browser, so it starts slowly by design (about 30 seconds).
  Plugins are found by listing the `plugins/` folder: serve the folder with `scripts/serve.py`, `scripts/serve.mjs` or `python3 -m http.server` and every plugin file in it is loaded. Opened as a plain file, the app reads the file names from `plugins/_list.html` (`npm run build`, `npm run plugins` and the Node dev server delete it and write it again from the plugin files actually in the folder; production does not need it, since the plugins are bundled). With no list it works as if the plugins did not exist.
- **Production: `production/`.** Generated from `index.html` by `npm run build`: precompiled, self-hosted, split into cacheable files, behind a loading screen. Deploy this folder (Netlify does it for you, see below).
  It must be served over HTTP(S); opening `production/index.html` as a file does not work (browsers block it). Use the server below.

## Setup (Fedora)

```bash
sudo dnf install nodejs npm python3 openssl     # Node 20+. Chromium only for `npm run measure`: sudo dnf install chromium
npm install
```

## Commands

| Command | What it does |
| --- | --- |
| `npm run build` | `index.html` → `production/`. Detects the plugins in `plugins/`, rewrites `plugins/_list.html`, and adds `production/kvish-<version>.zip` (the sources, for the "Download source code" button) when a plugin is AGPL. Online it also self-hosts the Google Fonts. |
| `npm run build -- --offline --no-fonts` | Same without network (uses `node_modules` and `.cache`; fonts stay on Google's servers). Also a quick compile check. |
| `python3 scripts/serve.py` | **Recommended local server.** Serves `production/` over HTTP (:8080) and HTTPS (:8443) at once, prints every address, no npm or Node needed to run it. |
| `npm run serve:py` / `npm run start:py` | The same; `start:py` builds first. `npm run dev:py` serves the source `index.html` (and `plugins/`) instead. |
| `npm run serve` / `npm run dev` | The Node server (HTTPS, or `serve:http` / `dev:http` for plain HTTP). Same behavior, same addresses. |
| `npm start` | Build, then serve production with the Node server. |
| `npm run measure` | Cold/warm load timings in real Chrome. `-- --runs 9 --throttle slow4g --cpu 4`, or `-- --url https://your.site/`. |

### Trying the production build on your PC and on the local network

```bash
npm run build                 # once, and after every change to index.html or plugins/
python3 scripts/serve.py      # prints:  http://localhost:8080/   https://localhost:8443/   and the same on your network address
```

- The **HTTP** address always works and needs no certificate. `http://localhost` is treated by browsers as a secure context, so everything works on this PC.
- The **HTTPS** address uses a self-signed certificate: the browser warns once ("Advanced" → continue). It is only needed on *other* PCs, because the clipboard buttons are disabled by browsers on plain HTTP away from localhost.
- **Other PCs cannot connect?** Fedora's firewall blocks the ports. The server checks firewalld and prints the exact lines, which are
  `sudo firewall-cmd --add-port=8080/tcp --add-port=8443/tcp` (until reboot) and the same with `--permanent`, followed by `sudo firewall-cmd --reload`.
- The server checks that every file `index.html` points to exists, and makes a request to itself before it says it is ready; a `FAILED` or `WARNING` line tells you what is wrong (usually: build again).
- `--port 9000 --https-port 9443` change the ports (a busy default port is skipped automatically), `--host 127.0.0.1` keeps it on this PC only, `--http-only` / `--https-only`, `--verbose` logs every request.
- Measuring: `CHROME_PATH=/usr/bin/chromium-browser npm run measure` (add `-- --headless` on a machine without a display).

## Plugins

A plugin is one `.html` file in `plugins/`, and its file name is its id. The app knows no plugin: it offers generic slots, reads only a plugin's data blocks, and behaves as if the slots were never there when the folder is empty. Delete a file and the plugin is gone.

| Slot | The plugin declares | The app does |
| --- | --- | --- |
| `postEffects` | per effect: `slot: { after: <built-in effect>, weight }` and its `controls` | lists it there (lower weight first), draws the controls, passes their values to the plugin's shader |
| `editor` | `contentType` and its button texts | shows the button wherever it holds that content, hands the content to the plugin's page and takes the result back |

Effects are named `<plugin id>-<effect key>`, and a plugin's own strings are private to it, so two plugins can use the same names. A content type has one editor (the first by id).

A plugin's `kv-plugin-attribution` block lists all of its own credits, so it is complete on its own; entries are separated by two empty lines. The app merges the lists into its About tab and shows an identical entry once.

A plugin under the AGPL makes the app offer `kvish-<version>.zip`, the sources of the build.

## Deploy to Netlify

Connect the repository: `netlify.toml` already runs `npm run build` and publishes `production/`.
Or build locally (online, so the fonts get self-hosted) and upload the `production/` folder.

## Loading screen

Production only. The card with the app name (SVG wordmark; text in Hebrew) and exactly two labels, "Loading the app" and "Please wait for a while", is painted first, in `en`, `he`, `it`, `es`, `ja`, `de` (`?lang=he` etc.). The name stands alone in the middle until the logo file has fully arrived; then it slides aside (CSS, 0.3 s) and the logo appears next to it (left of the name; right of it in Hebrew) with the liquid-glass reveal, which repeats every 5 s.

- Without GPU acceleration or WebGL2 the plain logo disappears and returns every 5 s with CSS only, because the shader would slow the app start. With reduced motion it stands still.
- Before running the app script the boot engine waits, at most 1.5 s, for the logo to be on screen: that script keeps the browser too busy to start the slide.
- The loader leaves as soon as the app is ready. `?noAutoReveal` keeps it open until you press "Open app".
- Files: `loader/micro.js` (language, shows the card), `loader/logo.js` (logo and slide), `loader/glass.js` (reveal), `loader/loader.css`. To add a language add one line in `loader/i18n.js`.

## Powered by "Paper Shaders" badge

This project uses code from [Paper Shaders](https://github.com/paper-design/shaders), licensed under the Apache License, Version 2.0 (Copyright Lost Coast Labs, Inc.).

The Paper logo is the intellectual property of Lost Coast Labs, Inc. (Paper) and is displayed in the application solely for attribution to indicate the incorporation of code from the repository above.

Use of the Paper logo within the application does not imply endorsement, sponsorship, or affiliation by Lost Coast Labs, Inc.
