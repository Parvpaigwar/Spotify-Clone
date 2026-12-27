// Marrow landing page: a few small behaviours. No framework, no dependencies, no animation loop.

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const phoneMQ = matchMedia('(max-width: 760px)');

// ---------- nav background once scrolled ----------
const nav = $('#nav');
const onScrollNav = () => nav.classList.toggle('is-scrolled', scrollY > 12);
addEventListener('scroll', onScrollNav, { passive: true });
onScrollNav();

// ---------- reveal on scroll (staggered inside the same parent) ----------
const revealIO = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) { e.target.classList.add('is-in'); revealIO.unobserve(e.target); }
}, { rootMargin: '0px 0px -8% 0px', threshold: 0.1 });
$$('.reveal').forEach((el) => {
  const sibs = [...el.parentElement.children].filter((c) => c.classList.contains('reveal'));
  el.style.setProperty('--d', `${Math.min(sibs.indexOf(el), 4) * 0.06}s`);
  revealIO.observe(el);
});

// ---------- FAQ: one answer open at a time ----------
const faqs = $$('.faq details');
faqs.forEach((d) => d.addEventListener('toggle', () => { if (d.open) faqs.forEach((o) => { if (o !== d) o.open = false; }); }));

// ---------- iPhone / iPad visitors: say plainly that the app is Android only ----------
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
if (isIOS) { const n = $('[data-ios-note]'); if (n) n.hidden = false; }

// ---------- APK: GitHub Releases (Actions attaches a signed marrow.apk to every version tag) ----------
// /download/marrow.apk on our domain redirects to the latest release asset (Caddyfile). Whether a release exists is
// asked from GitHub's API (anonymous + CORS; 404 = no release yet), cached in sessionStorage for 10 minutes because
// GitHub allows 60 anonymous requests per hour per IP. The markup starts as a working Download link (crawlers, no-JS
// visitors and a rate-limited API still get the APK); the API only adds version, size and checksum, and only a
// definite "no release / no marrow.apk asset" answer switches the button to "Coming soon".
// The file = web-bundle/marrow.apk (the newest app, built from main by site-apk.yml; label "Marrow <version>").
const RELEASE_API = 'https://api.github.com/repos/Parvpaigwar/Spotify-Clone/releases/tags/web-bundle';
const RELEASE_KEY = 'marrowApkSiteSS';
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
      const m = /^sha256:([0-9a-f]{64})$/i.exec(asset && asset.digest ? String(asset.digest) : '');
      const ver = /(\d+\.\d+\.\d+)/.exec(String(asset && asset.label || ''));
      apk = asset ? { tag: ver ? 'v' + ver[1] : '', size: asset.size || 0, sha256: m ? m[1].toLowerCase() : '' } : { none: true };
    }
  } catch { apk = null; }
  try { sessionStorage.setItem(RELEASE_KEY, JSON.stringify({ at: Date.now(), apk })); } catch { /* ignore */ }
  return apk;
}
(async () => {
  const apk = await latestApk();
  if (!apk) return;
  if (apk.none) {
    for (const a of $$('[data-apk]')) {
      a.classList.add('is-soon');
      a.removeAttribute('href');
      a.setAttribute('role', 'button');
      a.setAttribute('aria-disabled', 'true');
    }
    return;
  }
  const mb = apk.size ? ` · ${Math.round(apk.size / 1e6)} MB` : '';
  for (const a of $$('[data-apk]')) {
    const label = a.querySelector('[data-apk-label]');
    if (label) label.textContent = `Download APK${mb}`;
  }
  const box = $('[data-apk-meta]');
  if (!box) return;
  $('[data-apk-ver]', box).textContent = [apk.tag ? 'Version ' + apk.tag.replace(/^v/, '') : '', apk.size ? `${(apk.size / 1e6).toFixed(1)} MB` : ''].filter(Boolean).join(' · ');
  const sumRow = $('[data-apk-sum]', box);
  if (apk.sha256) {
    const code = $('code', sumRow);
    code.textContent = `SHA-256 ${apk.sha256.slice(0, 12)}…`;
    code.title = apk.sha256;
    const btn = $('button', sumRow);
    btn.addEventListener('click', async () => {
      let ok = false;
      try { await navigator.clipboard.writeText(apk.sha256); ok = true; } catch {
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

// ---------- phones: sticky "Open" bar between the hero and the download / closing sections ----------
const dock = $('#dock');
const dockLink = dock && dock.querySelector('a');
let heroGone = false, finalIn = false, getIn = false;
const setDock = () => {
  if (!dock) return;
  const on = phoneMQ.matches && heroGone && !finalIn && !getIn;
  dock.classList.toggle('is-on', on);
  document.documentElement.classList.toggle('dock-on', on);
  if (dockLink) dockLink.tabIndex = on ? 0 : -1;
  dock.setAttribute('aria-hidden', String(!on));
};
const watch = (el, opts, fn) => el && new IntersectionObserver(([e]) => { fn(e.isIntersecting); setDock(); }, opts).observe(el);
watch($('.hero'), { rootMargin: '-40% 0px 0px 0px' }, (v) => { heroGone = !v; });
watch($('.final'), {}, (v) => { finalIn = v; });
watch($('#download'), { rootMargin: '-30% 0px -30% 0px' }, (v) => { getIn = v; });
if (phoneMQ.addEventListener) phoneMQ.addEventListener('change', setDock);
setDock();

// ---------- videos: load when near, play only while visible (and only the active tour tab) ----------
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const loadVideo = (v) => {
  if (v.dataset.loaded) return;
  $$('source', v).forEach((s) => { s.src = s.dataset.src; });
  v.dataset.loaded = '1';
  v.load();
};
const inTab = (v) => { const shot = v.closest('.shot'); return !shot || shot.classList.contains('is-on'); };
const seen = new Set();
const videoIO = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const v = e.target;
    if (e.isIntersecting) { seen.add(v); if (inTab(v)) { loadVideo(v); if (!reduce) v.play().catch(() => {}); } }
    else { seen.delete(v); if (!v.paused) v.pause(); }
  }
}, { rootMargin: '200px 0px', threshold: 0.2 });
$$('video.lazy-video').forEach((v) => { if (reduce) v.controls = true; videoIO.observe(v); });

// ---------- tour: one screen at a time ----------
const CAPS = {
  song: 'The full song page: cover, controls, lyrics, the artist and what to play next.',
  viz: 'A visualizer that moves with the music.',
  time: 'Spin the record back through the decades. Each one brings its own songs.',
  search: 'Search songs, artists, albums and playlists. Your recent searches are kept.',
  playlist: 'Your playlists, with your own covers. Drag songs into any order.',
  blend: 'Bone Blend: one playlist mixed from you and your friends.',
  browse: "Browse by mood and genre when you don't know what to play.",
};
const tabs = $$('.tabs [role=tab]');
const cap = $('[data-tour-cap]');
const selectShot = (btn) => {
  tabs.forEach((b) => { const on = b === btn; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
  $$('.tour__panel .shot').forEach((s) => {
    const on = s.dataset.shot === btn.dataset.shot;
    s.classList.toggle('is-on', on);
    const v = $('video', s);
    if (!v) return;
    if (on && seen.has(v)) { loadVideo(v); if (!reduce) { v.currentTime = 0; v.play().catch(() => {}); } }
    else if (!on) v.pause();
  });
  if (cap) cap.textContent = CAPS[btn.dataset.shot] || '';
  const bar = btn.parentElement;
  if (bar.scrollWidth > bar.clientWidth) bar.scrollTo({ left: btn.offsetLeft - (bar.clientWidth - btn.offsetWidth) / 2, behavior: reduce ? 'auto' : 'smooth' });
};
tabs.forEach((btn, i) => {
  btn.tabIndex = i === 0 ? 0 : -1;
  btn.addEventListener('click', () => selectShot(btn));
  btn.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    const next = tabs[(i + d + tabs.length) % tabs.length];
    next.focus(); selectShot(next);
  });
});

// ---------- phone carousels: dots follow the swipe ----------
$$('[data-carousel]').forEach((track) => {
  const slides = [...track.children];
  const box = track.parentElement.querySelector('[data-dots]');
  if (!box) return;
  const dots = slides.map((s, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-label', `Show ${i + 1} of ${slides.length}`);
    b.addEventListener('click', () => track.scrollTo({ left: s.offsetLeft - (track.clientWidth - s.offsetWidth) / 2, behavior: reduce ? 'auto' : 'smooth' }));
    box.appendChild(b);
    return b;
  });
  let queued = false;
  const update = () => {
    queued = false;
    const mid = track.scrollLeft + track.clientWidth / 2;
    let best = 0, bestD = Infinity;
    slides.forEach((s, i) => { const d = Math.abs(s.offsetLeft + s.offsetWidth / 2 - mid); if (d < bestD) { bestD = d; best = i; } });
    dots.forEach((b, i) => b.setAttribute('aria-current', String(i === best)));
  };
  track.addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(update); } }, { passive: true });
  addEventListener('resize', update, { passive: true });
  update();
});
