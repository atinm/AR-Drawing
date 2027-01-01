/* Tracer — AR drawing & tracing projector
   Entirely client-side. No build step. */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const app = $('app');
  const cam = $('cam');
  const stage = $('stage');
  const overlay = $('overlay');
  const overlayImg = $('overlayImg');
  const grid = $('grid');
  const toastEl = $('toast');
  const camLabel = $('camLabel');
  const camError = $('camError');
  const camErrorMsg = $('camErrorMsg');
  const fileInput = $('file');
  const fileLabel = $('fileLabel');

  const ranges = {
    opacity: $('opacity'),
    scale: $('scale'),
    rotate: $('rotate'),
  };
  const outs = {
    opacity: $('outOpacity'),
    scale: $('outScale'),
    rotate: $('outRotate'),
  };

  const SETTINGS_KEY = 'tracer.settings';
  const LIMITS = { size: [0.1, 1], opacity: [0, 1] };

  /* ---------- State ---------- */
  const defaults = () => ({
    opacity: 0.6, size: 0.7, x: 0, y: 0, rot: 0, flip: 1, invert: 0, threeTone: false, grid: false,
  });
  let s = Object.assign(defaults(), loadSettings());
  let facing = 'environment';
  let stream = null;
  let track = null;
  let wakeLock = null;
  let wakeLockPending = false;
  let objectUrl = null;
  let threeToneUrl = null;
  let imageToken = 0;
  let saveTimer = null;
  let regTimer = null;

  function loadSettings() {
    try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch { return {}; }
  }
  function persist() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* quota / private mode */ }
    }, 200);
  }

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  /* ---------- Render ---------- */
  function render() {
    const st = app.style;
    st.setProperty('--o-opacity', s.opacity);
    st.setProperty('--o-size', s.size);
    st.setProperty('--o-x', s.x + 'px');
    st.setProperty('--o-y', s.y + 'px');
    st.setProperty('--o-rot', s.rot + 'deg');
    st.setProperty('--o-flip', s.flip);
    st.setProperty('--o-invert', s.invert);

    setRange(ranges.opacity, Math.round(s.opacity * 100));
    setRange(ranges.scale, Math.round(s.size * 100));
    setRange(ranges.rotate, Math.round(s.rot));
    outs.opacity.value = Math.round(s.opacity * 100) + '%';
    outs.scale.value = Math.round(s.size * 100) + '%';
    outs.rotate.value = Math.round(s.rot) + '°';

    $('btnFlipH').setAttribute('aria-pressed', s.flip === -1);
    $('btnThreeTone').setAttribute('aria-pressed', Boolean(s.threeTone));
    $('btnInvert').setAttribute('aria-pressed', s.invert === 1);
    $('btnGrid').setAttribute('aria-pressed', s.grid);
    grid.hidden = !s.grid;
  }

  function setRange(el, v) {
    if (document.activeElement !== el) el.value = v;
    const pct = ((v - el.min) / (el.max - el.min)) * 100;
    el.style.setProperty('--pct', pct + '%');
  }

  function flashReg() {
    overlay.classList.add('active');
    clearTimeout(regTimer);
    regTimer = setTimeout(() => overlay.classList.remove('active'), 900);
  }

  /* ---------- Toast ---------- */
  let toastTimer = null;
  function toast(msg, isErr = false, ms = 2200) {
    toastEl.textContent = msg;
    toastEl.classList.toggle('err', isErr);
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
  }

  /* ---------- Camera ---------- */
  async function startCamera(mode = facing) {
    stopCamera();
    app.dataset.cam = 'starting';
    camLabel.textContent = 'Starting…';
    camError.hidden = true;

    if (!navigator.mediaDevices?.getUserMedia) {
      showCamError('This browser cannot access the camera. Open the app in Chrome or Safari over HTTPS.');
      return;
    }

    const attempts = [
      { video: { facingMode: { exact: mode }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false },
      { video: { facingMode: mode, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false },
      { video: true, audio: false },
    ];

    let lastErr = null;
    for (const c of attempts) {
      try {
        stream = await navigator.mediaDevices.getUserMedia(c);
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        if (e.name === 'NotAllowedError' || e.name === 'SecurityError') break;
      }
    }
    if (!stream) {
      const name = lastErr?.name || '';
      const msg = name === 'NotAllowedError'
        ? 'Camera permission was denied. Allow camera access for this site in your browser settings, then try again.'
        : name === 'NotFoundError'
          ? 'No camera was found on this device.'
          : name === 'NotReadableError'
            ? 'The camera is in use by another app. Close it and try again.'
            : 'Could not start the camera. ' + (lastErr?.message || '');
      showCamError(msg);
      return;
    }

    facing = mode;
    track = stream.getVideoTracks()[0];
    cam.srcObject = stream;
    try { await cam.play(); } catch { /* autoplay policy: muted video will still play on interaction */ }

    app.dataset.cam = 'on';
    const settings = track.getSettings?.() || {};
    const f = settings.facingMode || mode;
    camLabel.textContent = f === 'user' ? 'Front' : 'Rear';
    camLabel.title = settings.width ? `${settings.width}×${settings.height}` : '';

    setupTorch();
    requestWakeLock();
    track.addEventListener('ended', () => { app.dataset.cam = 'off'; camLabel.textContent = 'Off'; });
  }

  function stopCamera() {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null; track = null;
    cam.srcObject = null;
    app.dataset.cam = 'off';
  }

  function showCamError(msg) {
    app.dataset.cam = 'off';
    camLabel.textContent = 'Off';
    camErrorMsg.textContent = msg;
    camError.hidden = false;
  }

  async function flipCamera() {
    const next = facing === 'environment' ? 'user' : 'environment';
    const btn = $('btnFlipCam');
    btn.disabled = true;
    await startCamera(next);
    btn.disabled = false;
  }

  /* Torch (rear camera flash), only when the track supports it */
  let torchOn = false;
  function setupTorch() {
    const btn = $('btnTorch');
    torchOn = false;
    btn.setAttribute('aria-pressed', 'false');
    const caps = track?.getCapabilities?.();
    btn.hidden = !(caps && caps.torch);
  }
  async function toggleTorch() {
    if (!track) return;
    try {
      torchOn = !torchOn;
      await track.applyConstraints({ advanced: [{ torch: torchOn }] });
      $('btnTorch').setAttribute('aria-pressed', String(torchOn));
    } catch {
      torchOn = false;
      toast('Torch is not available on this camera', true);
    }
  }

  /* Keep the screen awake while tracing */
  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    if (document.visibilityState !== 'visible') return;
    if (wakeLockPending || (wakeLock && !wakeLock.released)) return;
    wakeLockPending = true;
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      wakeLock = sentinel;
      sentinel.addEventListener('release', () => {
        if (wakeLock === sentinel) wakeLock = null;
      });
    } catch { /* low battery, policy, or awaiting user gesture */ }
    finally {
      wakeLockPending = false;
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      requestWakeLock();
      if (!stream || track?.readyState === 'ended') startCamera();
    }
  });
  window.addEventListener('pageshow', () => requestWakeLock());
  window.addEventListener('focus', () => requestWakeLock());
  // Retry on user interaction in case a prior request was blocked or released
  ['pointerdown', 'keydown'].forEach((evt) => {
    document.addEventListener(evt, () => {
      if (!wakeLock || wakeLock.released) requestWakeLock();
    }, { passive: true });
  });

  /* ---------- Image ---------- */
  const THREE_TONE = {
    maxDim: 1200,
    loCut: 85,
    hiCut: 170,
    light: 212, // light grey wash
    dark: 108,  // dark grey wash
    black: 16,  // black wash
  };

  function revokeImageUrls() {
    if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; }
    if (threeToneUrl) { URL.revokeObjectURL(threeToneUrl); threeToneUrl = null; }
  }

  function buildThreeTone(srcUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const iw = img.naturalWidth || img.width;
        const ih = img.naturalHeight || img.height;
        if (!iw || !ih) { reject(new Error('Invalid image size')); return; }

        const scale = Math.min(1, THREE_TONE.maxDim / Math.max(iw, ih));
        const w = Math.max(1, Math.round(iw * scale));
        const h = Math.max(1, Math.round(ih * scale));

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) { reject(new Error('Canvas unavailable')); return; }

        // Slight blur merges fine noise/texture into broad paintable wash shapes
        const blurPx = clamp(Math.round(Math.max(w, h) * 0.0025), 1, 3);
        ctx.filter = `blur(${blurPx}px)`;
        ctx.drawImage(img, 0, 0, w, h);
        ctx.filter = 'none';

        const imageData = ctx.getImageData(0, 0, w, h);
        const d = imageData.data;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] < 16) continue;
          const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          const v = lum < THREE_TONE.loCut
            ? THREE_TONE.black
            : lum < THREE_TONE.hiCut
              ? THREE_TONE.dark
              : THREE_TONE.light;
          d[i] = v;
          d[i + 1] = v;
          d[i + 2] = v;
        }
        ctx.putImageData(imageData, 0, 0);

        canvas.toBlob((blob) => {
          if (blob) resolve(URL.createObjectURL(blob));
          else reject(new Error('Could not render 3-tone image'));
        }, 'image/png');
      };
      img.onerror = () => reject(new Error('Could not load image'));
      img.src = srcUrl;
    });
  }

  async function applyOverlaySource(token = imageToken, onReady = null) {
    if (!objectUrl) return;
    let src = objectUrl;
    if (s.threeTone) {
      if (!threeToneUrl) {
        try {
          const built = await buildThreeTone(objectUrl);
          if (token !== imageToken) { URL.revokeObjectURL(built); return; }
          threeToneUrl = built;
        } catch {
          if (token !== imageToken) return;
          toast('Could not apply 3-tone wash', true);
          s.threeTone = false;
          render(); persist();
        }
      }
      if (s.threeTone && threeToneUrl) src = threeToneUrl;
    }
    if (token !== imageToken) return;
    overlayImg.onload = () => {
      app.dataset.state = 'ready';
      fileLabel.textContent = 'Change image';
      if (onReady) onReady();
      render();
    };
    overlayImg.onerror = () => toast('Could not open that image', true);
    overlayImg.src = src;
  }

  function setImage(blob, name) {
    if (!blob || !blob.type.startsWith('image/')) {
      toast('That file is not an image', true);
      return;
    }
    imageToken += 1;
    revokeImageUrls();
    objectUrl = URL.createObjectURL(blob);
    if (name) overlayImg.alt = name;
    applyOverlaySource(imageToken, flashReg);
    idbSet('overlay', blob).catch(() => {});
  }

  function removeImage() {
    imageToken += 1;
    overlayImg.removeAttribute('src');
    revokeImageUrls();
    app.dataset.state = 'empty';
    fileLabel.textContent = 'Choose image';
    fileInput.value = '';
    idbDel('overlay').catch(() => {});
  }

  function resetTransform() {
    Object.assign(s, { x: 0, y: 0, rot: 0, size: 0.7, flip: 1 });
    render(); persist(); flashReg();
  }

  /* ---------- IndexedDB (restore last image) ---------- */
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('tracer', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('files');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function idbSet(key, val) {
    const db = await idb();
    return new Promise((res, rej) => {
      const tx = db.transaction('files', 'readwrite');
      tx.objectStore('files').put(val, key);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
  }
  async function idbGet(key) {
    const db = await idb();
    return new Promise((res, rej) => {
      const r = db.transaction('files').objectStore('files').get(key);
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  async function idbDel(key) {
    const db = await idb();
    return new Promise((res, rej) => {
      const tx = db.transaction('files', 'readwrite');
      tx.objectStore('files').delete(key);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
  }

  /* ---------- Gestures on the stage (overlay never intercepts) ---------- */
  const pointers = new Map();
  let gesture = null;

  function isLocked() { return app.dataset.lock === 'on'; }

  stage.addEventListener('pointerdown', (e) => {
    if (app.dataset.state !== 'ready') return;
    if (isLocked()) { flashReg(); return; }
    stage.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    beginGesture();
    stage.classList.add('dragging');
    overlay.classList.add('active');
    clearTimeout(regTimer);
  });

  stage.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId) || !gesture) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...pointers.values()];

    if (pts.length === 1) {
      s.x = gesture.x + (pts[0].x - gesture.p0.x);
      s.y = gesture.y + (pts[0].y - gesture.p0.y);
    } else {
      const [a, b] = pts;
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      const ang = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
      const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      s.size = clamp(gesture.size * (dist / gesture.dist), LIMITS.size[0], LIMITS.size[1]);
      const rot = gesture.rot + (ang - gesture.ang);
      s.rot = ((rot + 180) % 360 + 360) % 360 - 180;
      s.x = gesture.x + (cx - gesture.c.x);
      s.y = gesture.y + (cy - gesture.c.y);
    }
    render();
  });

  const endPointer = (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pointers.size) { beginGesture(); return; }
    gesture = null;
    stage.classList.remove('dragging');
    persist();
    flashReg();
  };
  stage.addEventListener('pointerup', endPointer);
  stage.addEventListener('pointercancel', endPointer);

  function beginGesture() {
    const pts = [...pointers.values()];
    gesture = { x: s.x, y: s.y, size: s.size, rot: s.rot, p0: pts[0] };
    if (pts.length >= 2) {
      const [a, b] = pts;
      gesture.dist = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      gesture.ang = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
      gesture.c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
  }

  // Mouse wheel: resize (desktop testing convenience)
  stage.addEventListener('wheel', (e) => {
    if (app.dataset.state !== 'ready' || isLocked()) return;
    e.preventDefault();
    s.size = clamp(s.size * (e.deltaY < 0 ? 1.04 : 0.96), LIMITS.size[0], LIMITS.size[1]);
    render(); persist(); flashReg();
  }, { passive: false });

  /* ---------- Sliders ---------- */
  ranges.opacity.addEventListener('input', (e) => { s.opacity = e.target.value / 100; render(); persist(); });
  ranges.scale.addEventListener('input', (e) => { s.size = e.target.value / 100; render(); persist(); flashReg(); });
  ranges.rotate.addEventListener('input', (e) => { s.rot = +e.target.value; render(); persist(); flashReg(); });
  // Double-tap the rotate readout to snap back to 0°
  outs.rotate.addEventListener('dblclick', () => { s.rot = 0; render(); persist(); });

  /* ---------- Buttons ---------- */
  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    if (f) setImage(f, f.name);
  });
  $('btnPickEmpty').addEventListener('click', () => fileInput.click());
  $('btnRemove').addEventListener('click', removeImage);
  $('btnReset').addEventListener('click', resetTransform);
  $('btnFlipH').addEventListener('click', () => { s.flip = s.flip === 1 ? -1 : 1; render(); persist(); flashReg(); });
  $('btnThreeTone').addEventListener('click', () => {
    s.threeTone = !s.threeTone;
    render(); persist();
    applyOverlaySource(imageToken);
    toast(s.threeTone ? '3-tone wash on' : 'Original tones');
  });
  $('btnInvert').addEventListener('click', () => { s.invert = s.invert ? 0 : 1; render(); persist(); });
  $('btnGrid').addEventListener('click', () => { s.grid = !s.grid; render(); persist(); });
  $('btnLock').addEventListener('click', () => {
    const on = app.dataset.lock !== 'on';
    app.dataset.lock = on ? 'on' : 'off';
    $('btnLock').setAttribute('aria-pressed', String(on));
    toast(on ? 'Overlay locked' : 'Overlay unlocked');
  });
  $('btnFlipCam').addEventListener('click', flipCamera);
  $('btnTorch').addEventListener('click', toggleTorch);
  $('btnRetryCam').addEventListener('click', () => startCamera());
  $('btnFocus').addEventListener('click', () => setFocus(true));
  $('btnUnfocus').addEventListener('click', () => setFocus(false));

  function setFocus(on) {
    app.dataset.focus = on ? 'on' : 'off';
    $('btnUnfocus').hidden = !on;
  }

  /* Drag & drop (desktop) + paste */
  ['dragenter', 'dragover'].forEach((t) => document.addEventListener(t, (e) => e.preventDefault()));
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (f) setImage(f, f.name);
  });
  document.addEventListener('paste', (e) => {
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
    if (item) setImage(item.getAsFile(), 'pasted image');
  });

  /* ---------- Block native browser gestures ---------- */
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('gesturechange', (e) => e.preventDefault());
  document.addEventListener('touchmove', (e) => { if (e.scale && e.scale !== 1) e.preventDefault(); }, { passive: false });
  let lastTouch = 0;
  document.addEventListener('touchend', (e) => {
    const now = Date.now();
    if (now - lastTouch < 300 && !e.target.closest('input,button,label')) e.preventDefault();
    lastTouch = now;
  }, { passive: false });
  document.addEventListener('contextmenu', (e) => { if (!e.target.closest('input')) e.preventDefault(); });

  /* ---------- Keyboard (desktop) ---------- */
  document.addEventListener('keydown', (e) => {
    if (app.dataset.state !== 'ready' || e.target.matches('input')) return;
    const step = e.shiftKey ? 10 : 1;
    const map = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (map[e.key]) { e.preventDefault(); s.x += map[e.key][0]; s.y += map[e.key][1]; render(); persist(); flashReg(); }
    else if (e.key === 'r') resetTransform();
    else if (e.key === 't') $('btnThreeTone').click();
    else if (e.key === 'l') $('btnLock').click();
    else if (e.key === 'g') $('btnGrid').click();
    else if (e.key === 'f') setFocus(app.dataset.focus !== 'on');
    else if (e.key === 'Escape') setFocus(false);
  });

  /* ---------- Service worker ---------- */
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', async () => {
      try {
        const reg = await navigator.serviceWorker.register('./sw.js');
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          nw?.addEventListener('statechange', () => {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) {
              toast('Update ready. Reopen the app to use it.', false, 4000);
            }
          });
        });
      } catch { /* offline first load or unsupported */ }
    });
  }

  /* ---------- Boot ---------- */
  app.dataset.state = 'empty';
  app.dataset.focus = 'off';
  app.dataset.lock = 'off';
  render();
  requestWakeLock();
  startCamera('environment');
  idbGet('overlay').then((blob) => {
    if (blob) { setImage(blob); toast('Restored your last sketch'); }
  }).catch(() => {});
  if (new URLSearchParams(location.search).get('pick') === '1') {
    window.addEventListener('load', () => fileInput.click(), { once: true });
  }
})();
