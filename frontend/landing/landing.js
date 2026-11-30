// Marrow landing page: motion + small bits of behaviour. No framework, no dependencies.
// Everything animated runs in ONE requestAnimationFrame loop that only draws what is on screen,
// and stops entirely while the tab is hidden. prefers-reduced-motion = a calm, static page.

const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const finePointer = matchMedia('(pointer: fine)').matches;
const phoneMQ = matchMedia('(max-width: 760px)');
// Low-end / small screens: fewer particles, no canvas shadows, fewer equalizer bars (keeps phones at 60fps).
const lite = () => innerWidth < 768 || (navigator.hardwareConcurrency || 8) <= 4;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

// ---------- nav background once scrolled ----------
const nav = $('#nav');
const onScrollNav = () => nav.classList.toggle('is-scrolled', scrollY > 20);
addEventListener('scroll', onScrollNav, { passive: true });
onScrollNav();

// ---------- reveal on scroll ----------
const revealIO = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) { e.target.classList.add('is-in'); revealIO.unobserve(e.target); }
}, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
$$('.reveal').forEach((el, i) => {
  // stagger siblings in the same grid
  const sibs = [...el.parentElement.children].filter((c) => c.classList.contains('reveal'));
  el.style.setProperty('--d', `${Math.min(sibs.indexOf(el), 6) * 0.07}s`);
  revealIO.observe(el);
});

// ---------- screen tabs in the browser frame ----------
const tabs = $$('.tabs [role=tab]');
const selectShot = (btn) => {
  tabs.forEach((b) => b.setAttribute('aria-selected', String(b === btn)));
  $$('.browser__screen .shot').forEach((img) => img.classList.toggle('is-on', img.dataset.shot === btn.dataset.shot));
};
tabs.forEach((btn, i) => {
  btn.tabIndex = i === 0 ? 0 : -1;
  btn.addEventListener('click', () => { selectShot(btn); autoTabs = false; });
  btn.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    const next = tabs[(i + d + tabs.length) % tabs.length];
    tabs.forEach((b) => (b.tabIndex = b === next ? 0 : -1));
    next.focus(); selectShot(next); autoTabs = false;
  });
});
let autoTabs = !reduce;
let tabTimer = 0;

// ---------- APK: GitHub Releases (Actions attaches a signed marrow.apk to every version tag) ----------
// /download/marrow.apk on our domain redirects to the latest release asset (Caddyfile). Whether a release exists is
// asked from GitHub's API (anonymous + CORS; 404 = no release yet), cached in sessionStorage for 10 minutes because
// GitHub allows 60 anonymous requests per hour per IP. The markup starts as a working Download link (so crawlers,
// no-JS visitors and a rate-limited / unreachable API still get the APK); the API only adds version + checksum, and
// only a definite "no release / no marrow.apk asset" answer switches the button to "Coming soon".
const RELEASE_API = 'https://api.github.com/repos/Parvpaigwar/Spotify-Clone/releases/latest';
const RELEASE_KEY = 'marrowApkReleaseSS';
async function latestApk() {
  try {
    const hit = JSON.parse(sessionStorage.getItem(RELEASE_KEY) || 'null');
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.apk;
  } catch { /* storage blocked: just ask GitHub */ }
  let apk = null; // null = unknown (offline, rate limited): keep the Download link
  try {
    const r = await fetch(RELEASE_API, { headers: { Accept: 'application/vnd.github+json' } });
    if (r.status === 404) apk = { none: true };
    if (r.ok) {
      const rel = await r.json();
      const asset = (rel.assets || []).find((a) => a.name === 'marrow.apk');
      // digest = "sha256:<hex>" (GitHub computes it for every release asset); missing → no checksum shown
      const m = /^sha256:([0-9a-f]{64})$/i.exec(asset && asset.digest ? String(asset.digest) : '');
      apk = asset ? { tag: rel.tag_name || '', size: asset.size || 0, sha256: m ? m[1].toLowerCase() : '' } : { none: true };
    }
  } catch { apk = null; }
  try { sessionStorage.setItem(RELEASE_KEY, JSON.stringify({ at: Date.now(), apk })); } catch { /* ignore */ }
  return apk;
}
(async () => {
  const apk = await latestApk();
  if (!apk) return; // unknown: the markup's Download link stays
  if (apk.none) {
    // GitHub says there is no APK yet: show "Coming soon" instead of a link that would 404
    for (const a of $$('[data-apk]')) {
      a.classList.add('is-soon');
      a.removeAttribute('href');
      a.setAttribute('role', 'button');
      a.setAttribute('aria-disabled', 'true');
      a.setAttribute('tabindex', '0');
    }
    return;
  }
  const mb = apk.size ? ` · ${Math.max(1, Math.round(apk.size / 1048576))} MB` : '';
  for (const a of $$('[data-apk]')) {
    const label = a.querySelector('[data-apk-label]');
    if (label) label.textContent = `Download ${apk.tag}${mb}`.replace('Download  ·', 'Download ·');
  }
  // version, size and checksum under the button (only from the API answer, never hard-coded)
  const box = $('[data-apk-meta]');
  if (!box) return;
  const ver = $('[data-apk-ver]', box);
  ver.textContent = [apk.tag, apk.size ? `${(apk.size / 1048576).toFixed(1)} MB` : ''].filter(Boolean).join(' · ');
  const sumRow = $('[data-apk-sum]', box);
  if (apk.sha256) {
    $('code', sumRow).textContent = `SHA-256: ${apk.sha256.slice(0, 16)}…`;
    $('code', sumRow).title = apk.sha256;
    const btn = $('button', sumRow);
    btn.addEventListener('click', async () => {
      let ok = false;
      try { await navigator.clipboard.writeText(apk.sha256); ok = true; } catch {
        // older browsers / no permission: select-and-copy fallback
        const ta = Object.assign(document.createElement('textarea'), { value: apk.sha256 });
        ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select();
        try { ok = document.execCommand('copy'); } catch { ok = false; }
        ta.remove();
      }
      btn.textContent = ok ? 'Copied' : 'Copy failed';
      btn.classList.toggle('is-done', ok);
      setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('is-done'); }, 1800);
    });
    sumRow.hidden = false;
  }
  box.hidden = false;
})();

// ---------- cursor light on tiles / cards ----------
if (finePointer) {
  $$('[data-glow]').forEach((el) => el.addEventListener('pointermove', (e) => {
    const r = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${e.clientX - r.left}px`);
    el.style.setProperty('--my', `${e.clientY - r.top}px`);
  }));
}

// ---------- lazy videos: load when near, play only while visible ----------
const videos = $$('video.lazy-video');
if (reduce) videos.forEach((v) => { v.controls = true; });
const videoIO = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const v = e.target;
    if (e.isIntersecting) {
      if (!v.dataset.loaded) {
        $$('source', v).forEach((s) => (s.src = s.dataset.src));
        v.dataset.loaded = '1';
        v.load();
      }
      if (!reduce) v.play().catch(() => {});
    } else if (!v.paused) v.pause();
  }
}, { rootMargin: '200px 0px', threshold: 0.25 });
videos.forEach((v) => videoIO.observe(v));

// ---------- visibility of animated areas (so the loop only draws what you see) ----------
const visible = new Set();
const visIO = new IntersectionObserver((entries) => {
  for (const e of entries) e.isIntersecting ? visible.add(e.target) : visible.delete(e.target);
});

// ---------- hero: bone dust particles ----------
const hero = $('.hero');
const dust = $('.hero__dust');
const dctx = dust.getContext('2d');
let DW = 0, DH = 0, DPR = 1;
const motes = [];
function sizeDust() {
  DPR = Math.min(devicePixelRatio || 1, 2);
  DW = hero.clientWidth; DH = hero.clientHeight;
  dust.width = DW * DPR; dust.height = DH * DPR;
  dctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  const n = Math.round(Math.min(lite() ? 26 : 90, (DW * DH) / (lite() ? 22000 : 14000)));
  motes.length = 0;
  for (let i = 0; i < n; i++) motes.push(newMote(true));
}
function newMote(anywhere) {
  const bone = Math.random() < 0.14;
  return {
    x: Math.random() * DW, y: anywhere ? Math.random() * DH : DH + 10,
    r: bone ? 5 + Math.random() * 4 : 0.6 + Math.random() * 1.8,
    vy: -(0.15 + Math.random() * 0.45), vx: (Math.random() - 0.5) * 0.2,
    a: Math.random() * Math.PI * 2, va: (Math.random() - 0.5) * 0.02,
    hue: Math.random() < 0.2 ? '255,92,170' : Math.random() < 0.5 ? '195,155,255' : '244,238,251',
    o: 0.25 + Math.random() * 0.55, bone,
  };
}
function drawBone(m) {
  const L = m.r * 1.6, k = m.r * 0.42;
  dctx.save(); dctx.translate(m.x, m.y); dctx.rotate(m.a);
  dctx.fillStyle = `rgba(244,238,251,${m.o * 0.55})`;
  dctx.fillRect(-L, -k * 0.55, L * 2, k * 1.1);
  for (const sx of [-L, L]) for (const sy of [-k * 0.7, k * 0.7]) { dctx.beginPath(); dctx.arc(sx, sy, k * 0.75, 0, 7); dctx.fill(); }
  dctx.restore();
}
function drawDust(t) {
  dctx.clearRect(0, 0, DW, DH);
  for (const m of motes) {
    if (!reduce) {
      m.y += m.vy; m.x += m.vx + Math.sin((t / 1600) + m.a) * 0.15 + mouse.vx * 0.02 * (m.r / 2); m.a += m.va;
      if (m.y < -20) Object.assign(m, newMote(false));
    }
    if (m.bone) { drawBone(m); continue; }
    dctx.beginPath(); dctx.arc(m.x, m.y, m.r, 0, 7);
    dctx.fillStyle = `rgba(${m.hue},${m.o})`;
    if (!liteMode) { dctx.shadowColor = `rgba(${m.hue},0.9)`; dctx.shadowBlur = m.r * 4; }
    dctx.fill();
  }
  dctx.shadowBlur = 0;
}

// ---------- hero: radial equalizer ring around the record ----------
const eq = $('.stage__eq');
const ectx = eq.getContext('2d');
let EW = 0;
let liteMode = lite();
const MAX_BARS = 120;
let BARS = liteMode ? 72 : MAX_BARS;
const levels = new Float32Array(MAX_BARS);
function sizeEq() {
  liteMode = lite(); BARS = liteMode ? 72 : MAX_BARS;
  const s = eq.clientWidth; EW = s;
  eq.width = s * DPR; eq.height = s * DPR;
  ectx.setTransform(DPR, 0, 0, DPR, 0, 0);
}
function drawEq(t) {
  ectx.clearRect(0, 0, EW, EW);
  // the ring hugs the record: phones show it bigger and less tilted (see the phone layer in landing.css)
  const ph = phoneMQ.matches, c = EW / 2, R = EW * (ph ? 0.375 : 0.335), fl = ph ? 0.9 : 0.78;
  // a fake but musical-looking signal: a beat every ~0.48 s + a few rolling waves
  const beat = Math.pow(Math.max(0, Math.sin((t / 480) * Math.PI)), 12);
  for (let i = 0; i < BARS; i++) {
    const p = i / BARS;
    const target = reduce ? 0.35 + 0.25 * Math.sin(p * Math.PI * 6) ** 2
      : 0.18 + 0.32 * Math.abs(Math.sin(p * 9 + t / 700)) * Math.abs(Math.cos(p * 4 - t / 1100))
        + 0.5 * beat * Math.abs(Math.sin(p * Math.PI * 4)) + 0.12 * Math.random();
    levels[i] = reduce ? target : levels[i] + (target - levels[i]) * 0.18;
    const a = p * Math.PI * 2 - Math.PI / 2, len = 6 + levels[i] * EW * (ph ? 0.085 : 0.1);
    const x1 = c + Math.cos(a) * R, y1 = c + Math.sin(a) * R * fl;
    const x2 = c + Math.cos(a) * (R + len), y2 = c + Math.sin(a) * (R + len) * fl;
    const g = ectx.createLinearGradient(x1, y1, x2, y2);
    g.addColorStop(0, 'rgba(155,92,255,0.15)'); g.addColorStop(1, p > 0.4 && p < 0.6 ? 'rgba(255,92,170,0.9)' : 'rgba(195,155,255,0.85)');
    ectx.strokeStyle = g; ectx.lineWidth = Math.max(2, EW / (liteMode ? 150 : 190)); ectx.lineCap = 'round';
    ectx.beginPath(); ectx.moveTo(x1, y1); ectx.lineTo(x2, y2); ectx.stroke();
  }
}

// ---------- pointer: hero parallax + 3D tilt ----------
const mouse = { x: 0, y: 0, tx: 0, ty: 0, vx: 0 };
if (finePointer && !reduce) {
  addEventListener('pointermove', (e) => {
    const nx = e.clientX / innerWidth - 0.5, ny = e.clientY / innerHeight - 0.5;
    mouse.vx = (nx - mouse.tx) * 400; mouse.tx = nx; mouse.ty = ny;
  }, { passive: true });
}
// Touch screens: tilt from the device orientation, but only where it needs no permission prompt (Android).
// iOS asks for permission (DeviceOrientationEvent.requestPermission): skipped on purpose.
if (!finePointer && !reduce && 'DeviceOrientationEvent' in window && typeof DeviceOrientationEvent.requestPermission !== 'function') {
  let base = null;
  addEventListener('deviceorientation', (e) => {
    if (e.beta == null || e.gamma == null) return;
    if (!base) base = { b: e.beta, g: e.gamma };
    mouse.tx = Math.max(-0.5, Math.min(0.5, (e.gamma - base.g) / 50));
    mouse.ty = Math.max(-0.5, Math.min(0.5, (e.beta - base.b) / 60));
  }, { passive: true });
}
const floats = $$('.float');
const heroTilt = $('[data-tilt-hero] .vinyl');
const devices = $('[data-scroll-tilt]');
const devicesInner = $('[data-tilt]');
if (finePointer && !reduce && devicesInner) {
  devices.addEventListener('pointermove', (e) => {
    const r = devices.getBoundingClientRect();
    devicesInner.style.setProperty('--tx', (((e.clientX - r.left) / r.width - 0.5) * 8).toFixed(2));
    devicesInner.style.setProperty('--ty', (-((e.clientY - r.top) / r.height - 0.5) * 6).toFixed(2));
  });
  devices.addEventListener('pointerleave', () => { devicesInner.style.setProperty('--tx', 0); devicesInner.style.setProperty('--ty', 0); });
}

// ---------- karaoke tile: word-fill along the current line ----------
const kLines = $$('.karaoke .k-line');
const kText = kLines.map((l) => l.textContent);
let kIdx = 1, kStart = 0;
const K_LINE_MS = 2600;
function setKaraoke(i) {
  kLines.forEach((l, j) => {
    l.classList.toggle('is-now', j === i); l.classList.toggle('is-past', j < i);
    l.innerHTML = j === i ? `<span>${kText[j]}</span>` : kText[j];
  });
}
function drawKaraoke(t) {
  if (!kStart) kStart = t;
  let k = (t - kStart) / K_LINE_MS;
  if (k >= 1) { kIdx = (kIdx + 1) % kLines.length; kStart = t; k = 0; setKaraoke(kIdx); }
  const span = kLines[kIdx].firstElementChild;
  if (span) span.style.setProperty('--k', `${Math.min(100, k * 115).toFixed(1)}%`);
}

// ---------- ride tile: road length for the drive animation ----------
const ride = $('.ride');
const sizeRide = () => ride && ride.style.setProperty('--road', `${ride.clientWidth}px`);

// ---------- scroll-driven tilt of the device stack ----------
function scrollTilt() {
  if (!devices) return;
  const r = devices.getBoundingClientRect();
  const p = Math.min(1, Math.max(0, 1 - (r.top - innerHeight * 0.15) / (innerHeight * 0.85)));
  devicesInner.style.setProperty('--sx', ((1 - p) * 22).toFixed(2));
  devicesInner.style.setProperty('--sp', p.toFixed(3));
}

// ---------- phone carousels (tour, features, starter playlists): dots + depth ----------
const carousels = $$('[data-carousel]').map((track) => {
  const slides = [...track.children];
  let dotsBox = track.nextElementSibling;
  if (!dotsBox || !dotsBox.matches('[data-dots]')) dotsBox = track.parentElement.querySelector(':scope > [data-dots]');
  const dots = slides.map((s, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-label', `Show ${i + 1} of ${slides.length}`);
    b.addEventListener('click', () => {
      track.scrollTo({ left: s.offsetLeft - (track.clientWidth - s.offsetWidth) / 2, behavior: reduce ? 'auto' : 'smooth' });
    });
    if (dotsBox) dotsBox.appendChild(b);
    return b;
  });
  const depth = track.classList.contains('pcar__track');
  let queued = false;
  const update = () => {
    queued = false;
    const mid = track.scrollLeft + track.clientWidth / 2;
    let best = 0, bestD = Infinity;
    slides.forEach((s, i) => {
      const d = Math.abs(s.offsetLeft + s.offsetWidth / 2 - mid);
      if (d < bestD) { bestD = d; best = i; }
      if (depth) s.style.setProperty('--dist', Math.min(1, d / (s.offsetWidth + 14)).toFixed(3));
    });
    dots.forEach((b, i) => b.setAttribute('aria-current', String(i === best)));
  };
  track.addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(update); } }, { passive: true });
  update();
  return update;
});

// ---------- phones: sticky "Open the web player" bar between the hero and the closing call to action ----------
const dock = $('#dock');
const dockLink = dock ? dock.querySelector('a') : null;
const finalSec = $('.final');
const getSec = $('#get');
let heroGone = false, finalIn = false, getIn = false;
const setDock = () => {
  if (!dock) return;
  // hidden while the hero, the "Two ways to listen" cards or the closing call to action already show the button
  const on = phoneMQ.matches && heroGone && !finalIn && !getIn;
  dock.classList.toggle("is-on", on);
  document.documentElement.classList.toggle("dock-on", on);
  if (dockLink) dockLink.tabIndex = on ? 0 : -1;
  dock.setAttribute('aria-hidden', String(!on));
};
new IntersectionObserver(([e]) => { heroGone = !e.isIntersecting; setDock(); }, { threshold: 0, rootMargin: '-40% 0px 0px 0px' }).observe(hero);
if (finalSec) new IntersectionObserver(([e]) => { finalIn = e.isIntersecting; setDock(); }).observe(finalSec);
if (getSec) new IntersectionObserver(([e]) => { getIn = e.isIntersecting; setDock(); }, { rootMargin: '-30% 0px -30% 0px' }).observe(getSec);
if (phoneMQ.addEventListener) phoneMQ.addEventListener('change', setDock);
setDock();

// ---------- main loop ----------
let running = false;
function frame(t) {
  if (document.hidden) { running = false; return; }
  if (visible.has(hero)) {
    drawDust(t); drawEq(t);
    mouse.x += (mouse.tx - mouse.x) * 0.06; mouse.y += (mouse.ty - mouse.y) * 0.06; mouse.vx *= 0.9;
    floats.forEach((f) => {
      const d = +f.dataset.depth;
      f.style.setProperty('--px', (mouse.x * 60 * d - scrollY * 0.12 * d).toFixed(1));
      f.style.setProperty('--py', (mouse.y * 50 * d - scrollY * 0.25 * d).toFixed(1));
    });
    heroTilt.style.setProperty('--tx', (mouse.x * 18).toFixed(2));
    heroTilt.style.setProperty('--ty', (mouse.y * -14).toFixed(2));
  }
  if (visible.has(kLines[0]?.parentElement)) drawKaraoke(t);
  if (autoTabs && visible.has(devices)) {
    if (!tabTimer) tabTimer = t;
    if (t - tabTimer > 3800) {
      tabTimer = t;
      const i = tabs.findIndex((b) => b.getAttribute('aria-selected') === 'true');
      selectShot(tabs[(i + 1) % tabs.length]);
    }
  }
  scrollTilt();
  requestAnimationFrame(frame);
}
function start() { if (!running && !document.hidden) { running = true; requestAnimationFrame(frame); } }

function resize() { sizeDust(); sizeEq(); sizeRide(); carousels.forEach((u) => u()); }
addEventListener('resize', () => { resize(); if (reduce) { drawDust(0); drawEq(0); } }, { passive: true });
resize();
[hero, kLines[0]?.parentElement, devices].filter(Boolean).forEach((el) => visIO.observe(el));
setKaraoke(kIdx);

if (reduce) {
  // calm version: draw the hero once, no loop
  drawDust(0); drawEq(0); scrollTilt();
  devicesInner?.style.setProperty('--sx', 0); devicesInner?.style.setProperty('--sp', 1);
} else {
  document.addEventListener('visibilitychange', start);
  start();
}
