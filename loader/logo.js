/* The logo in the loader card. Until the logo file is completely here the app name stands alone in the middle; only then:
     1. .logo-on -> the name slides aside (CSS transition, loader.css), so that logo + gap + name are centred together
                    (left of the name in left-to-right languages, right of it in Hebrew);
     2. the liquid-glass reveal plays and repeats every 5 s (glass.js, in a worker so that starting the app cannot freeze it).
   No WebGL2, no GPU acceleration or any failure: the plain logo, which disappears and comes back every 5 s with CSS only (loader.css). Reduced motion: it just
   stands there. A logo that never loads: the name simply stays in the middle. */
(function () {
  'use strict';
  var d = document, L = d.getElementById('kv-ld'), img = L.querySelector('.kv-ld-logo'), canvas = L.querySelector('.kv-ld-glass');
  var worker = null, glass = null, shown = 0, stopped = 0, have = 0;   // have = the logo file is here
  var settle, settled = new Promise(function (r) { settle = r; });   // boot.js: the logo is on screen (or there will be none)
  var liquid = !!window.WebGL2RenderingContext && !(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);

  function box() { return { w: canvas.clientWidth || 112, h: canvas.clientHeight || 112, dpr: Math.min(window.devicePixelRatio || 1, 2) }; }
  function plain() { L.classList.remove('gl'); }   // the <img> takes over from the canvas
  function show(liquid) {
    if (shown || stopped) return; shown = 1;
    // two frames: the centred name has certainly been painted, so there is a position to slide from
    requestAnimationFrame(function () { requestAnimationFrame(function () {
      if (stopped) return;
      if (liquid && (worker || glass)) { L.classList.add('gl'); if (worker) worker.postMessage({ t: 'play' }); else glass.play(); }
      L.classList.add('logo-on');
      try { performance.mark('kv:logo'); } catch (e) { /* measuring only */ }
      requestAnimationFrame(function () { setTimeout(settle); });   // one more frame: the slide has been handed to the compositor
    }); });
  }
  function onPage() {
    if (glass || shown || stopped) return;
    glass = KVGlass(canvas, box(), function () { glass = null; plain(); });
    if (typeof glass === 'string' || (glass && glass.load(img) !== 'ready')) glass = null;
    show(!!glass);
  }
  function dropWorker() {   // it could not draw: a transferred canvas cannot be taken back, so put a fresh one in its place
    if (!worker) return;
    worker.terminate(); worker = null;
    var fresh = canvas.cloneNode(false); canvas.replaceWith(fresh); canvas = fresh;
    if (shown) plain(); else if (have) onPage();   // not loaded yet: loaded() gets there
  }
  function startWorker() {   // right away, so the shader compiles while the logo file is on its way
    try {
      var code = 'var G;' + KVGlass.toString() + ';onmessage=function(e){var m=e.data;if(m.t==="init"){G=KVGlass(m.canvas,m.box,function(){postMessage("fail")});if(!G)postMessage("fail");else if(G==="slow"){G=null;postMessage("slow")}}else if(G){if(m.t==="logo")postMessage(G.load(m.image));else if(m.t==="play")G.play();else if(m.t==="size")G.size(m.box)}}';
      worker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
      worker.onmessage = function (e) {
        if (e.data === 'ready') show(true);
        else if (e.data === 'slow') { worker.terminate(); worker = null; liquid = false; plain(); if (have) show(false); }   // it would be just as slow on the page
        else dropWorker();
      };
      worker.onerror = function (e) { e.preventDefault(); dropWorker(); };
      var size = box(), off = canvas.transferControlToOffscreen();
      worker.postMessage({ t: 'init', canvas: off, box: size }, [off]);
    } catch (e) { dropWorker(); }
  }
  function loaded() {
    if (stopped) return;
    have = 1;
    if (!liquid) return show(false);
    if (!worker) return onPage();
    createImageBitmap(img).then(function (bitmap) { if (worker) worker.postMessage({ t: 'logo', image: bitmap }, [bitmap]); }, dropWorker);
  }
  // "loaded" means the whole file is here and decoded: a half-received picture is never shown
  function whenLoaded() {
    var done = function () { if (img.naturalWidth) loaded(); };
    var later = function () { if (img.complete) done(); else img.addEventListener('load', done, { once: true }); };
    if (img.decode) img.decode().then(done, later); else later();
  }
  function resized() { if (worker) worker.postMessage({ t: 'size', box: box() }); else if (glass) glass.size(box()); }
  addEventListener('resize', resized);
  window.KV_LD_LOGO = { settled: settled, stop: function () { stopped = 1; removeEventListener('resize', resized); if (worker) worker.terminate(); if (glass) glass.dispose(); worker = glass = null; } };   // boot.js, once the loader is gone
  if (!img.getAttribute('src')) { settle(); return; }
  img.addEventListener('error', function () { settle(); }, { once: true });
  if (liquid && window.Worker && window.OffscreenCanvas && canvas.transferControlToOffscreen && window.createImageBitmap) startWorker();
  whenLoaded();
})();
