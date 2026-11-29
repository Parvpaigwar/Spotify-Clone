import { DecimalPipe } from '@angular/common';
import { Component, ElementRef, NgZone, OnDestroy, ViewEncapsulation, afterNextRender, computed, effect, inject, signal, untracked } from '@angular/core';
import { UiStateService } from '../../core/ui-state.service';
import { StorageService } from '../../core/storage.service';
import { StoredSong } from '../../core/models';
import { AnalysisHandle, AnalysisSource, AudioAnalysisService, BANDS } from '../../core/audio-analysis.service';
import { PlayerService } from '../../playback/player.service';
import { PlaySongService } from '../../playback/play-song.service';
import { NavigationService } from '../../playback/navigation.service';
import { ViewService } from '../../browse/view.service';
import { VizFrame } from '../../now-playing/visualizer/viz-renderer';
import { BoneBeatsEngine, Difficulty, LEAD, Note, NoteState, WINDOW, buildChart } from './bone-beats-engine';
import { BoneBeatsRenderer } from './bone-beats-renderer';
import { BoneBeatsService } from './bone-beats.service';

type GameState = 'idle' | 'intro' | 'calibrate' | 'playing' | 'results';

interface Results {
  score: number;
  accuracy: number;
  bestCombo: number;
  perfect: number;
  good: number;
  miss: number;
  complete: boolean;
  newBest: boolean;
  best: number;
  song: string;
  songId: string;
  difficulty: Difficulty;
}

const CAL_TAPS = 8;
const SOURCE_LABEL: Record<AnalysisSource, string> = {
  precomputed: 'Beats read from the whole song',
  live: 'Beats heard live',
  synthetic: 'Beats from the song’s pulse',
  none: 'Waiting for the music',
};

/** The player's clock, smoothed: audio.currentTime / the video's time advance in steps, so between readings the
 *  time is extrapolated with performance.now() and pulled gently towards each new reading (snapped on a jump). */
class PlaybackClock {
  t = 0;
  perf = 0;
  playing = false;
  read(raw: { time: number; playing: boolean }, now: number): number {
    if (!raw.playing) {
      this.t = raw.time;
      this.perf = now;
      this.playing = false;
      return this.t;
    }
    const predicted = this.playing ? this.t + (now - this.perf) / 1000 : raw.time;
    const err = raw.time - predicted;
    this.t = Math.abs(err) > 0.08 ? raw.time : predicted + err * 0.12;
    this.perf = now;
    this.playing = true;
    return this.t;
  }
  /** Playback time at a performance.now() timestamp (an input event's timeStamp). */
  at(stamp: number): number {
    return this.playing ? this.t + (stamp - this.perf) / 1000 : this.t;
  }
}

// "Bone Beats": a rhythm game played to whatever song is playing (after a reel the user sent). Comets fly in on the
// song's real beats (AudioAnalysisService: precomputed / live / synthetic) and must be tapped (tap / click anywhere,
// Space, F / J, ← / →) when they reach the centre disc's glowing ring: ±60 ms Perfect, ±120 ms Good, else Miss.
// The centre counter counts down the bones (notes) left; combo, score and accuracy above. The song keeps playing:
// the game never pauses or changes playback except with its own Play / Dig again / Next song buttons.
// Performance (the "Smooth animations rule"): one moving canvas over a pre-rendered one, drawn in
// requestAnimationFrame outside Angular, devicePixelRatio ≤ 2, pooled notes / particles, the HUD written straight to
// the DOM only when a value changes; the loop stops while the page is hidden or the game is off screen; the time is
// PlayerService.getPlaybackTime() every frame (smoothed), inputs are timed by their event timeStamp.
@Component({
  selector: 'section[app-bone-beats]',
  encapsulation: ViewEncapsulation.None,
  imports: [DecimalPipe],
  host: { class: 'bb', '[attr.data-state]': 'state()', '[class.is-reduced]': 'reduced' },
  template: `<div class="bb-stage" aria-label="Bone Beats">
    <canvas class="bb-canvas bb-bg" aria-hidden="true"></canvas>
    <canvas class="bb-canvas bb-fg" aria-hidden="true"></canvas>
    <div class="bb-disc" aria-live="off">
      <span class="bb-count">0</span>
      <small class="bb-count-label">bones left</small>
    </div>
    <div class="bb-judge" aria-hidden="true"></div>

    @if (state() === 'playing') {
      <div class="bb-hud">
        <div class="bb-hud-score"><b class="bb-score">0</b><small>score</small></div>
        <div class="bb-hud-combo"><b class="bb-combo">0</b><small class="bb-mult">combo</small></div>
        <div class="bb-hud-acc"><b class="bb-acc">100%</b><small>accuracy</small></div>
      </div>
      <p class="bb-hint" [class.is-gone]="hintGone()">Tap, click or press <kbd>Space</kbd> when a comet hits the ring</p>
    }
    @if (state() === 'playing' || state() === 'calibrate') {
      <button type="button" class="bb-quit" (click)="quit()" aria-label="Quit the round" title="Quit (Esc)"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
    }

    @switch (state()) {
      @case ('idle') {
        <div class="bb-panel bb-panel--idle">
          <img class="bb-panel-art" src="/theme/pins/dancing-earbuds.webp" alt="" aria-hidden="true" />
          <p class="bb-kicker">Bone Beats</p>
          <h1 class="bb-title">Play something to dig to</h1>
          <p class="bb-sub">Comets fly in on the beat of the song that's playing. Pick one and catch them on the ring.</p>
          @if (ui.nowSong(); as s) {
            <button type="button" class="bb-btn bb-btn--main" (click)="play()"><i class="fa-solid fa-play" aria-hidden="true"></i> Play “{{ s.songName }}”</button>
          }
          @if (picks().length) {
            <ul class="bb-picks" aria-label="Quick picks">
              @for (p of picks(); track p.id) {
                <li><button type="button" class="bb-pick" (click)="pick(p)"><img [src]="p.songImage" alt="" loading="lazy" /><span><b>{{ p.songName }}</b><small>{{ p.songSinger }}</small></span><i class="fa-solid fa-play" aria-hidden="true"></i></button></li>
              }
            </ul>
          }
        </div>
      }
      @case ('intro') {
        <div class="bb-panel bb-panel--intro">
          <p class="bb-kicker"><i class="fa-solid fa-bone" aria-hidden="true"></i> Bone Beats</p>
          <h1 class="bb-title bb-song">{{ ui.nowSong()?.songName }}</h1>
          <p class="bb-sub">{{ ui.nowSong()?.songSinger }}</p>
          <div class="bb-diff" role="radiogroup" aria-label="Difficulty">
            @for (d of diffs; track d.id) {
              <button type="button" role="radio" [attr.aria-checked]="game.difficulty() === d.id" [class.is-on]="game.difficulty() === d.id" [attr.data-diff]="d.id" (click)="game.setDifficulty(d.id)"><b>{{ d.label }}</b><small>{{ d.note }}</small></button>
            }
          </div>
          <p class="bb-best">@if (best(); as b) {Best on this song <b>{{ b.best | number }}</b> · {{ b.acc }}%} @else {No bones dug on this song yet}</p>
          <button type="button" class="bb-btn bb-btn--main bb-start" [disabled]="!canStart()" (click)="start()">
            @if (canStart()) {<i class="fa-solid fa-play" aria-hidden="true"></i> Dig in} @else {<i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i> Reading the song’s bones…}
          </button>
          <p class="bb-source" [attr.data-source]="source()">{{ sourceLabel() }}</p>
          <div class="bb-latency">
            <label for="bbOffset">Audio delay <b>{{ game.offsetMs() > 0 ? '+' : '' }}{{ game.offsetMs() }} ms</b></label>
            <input id="bbOffset" type="range" min="-150" max="150" step="5" [value]="game.offsetMs()" (input)="game.setOffset(+$any($event.target).value)" />
            <button type="button" class="bb-btn bb-btn--ghost" (click)="calibrate()"><i class="fa-solid fa-sliders" aria-hidden="true"></i> Tap to calibrate</button>
          </div>
        </div>
      }
      @case ('calibrate') {
        <div class="bb-panel bb-panel--cal" aria-live="polite">
          <p class="bb-kicker">Calibrate</p>
          @if (calResult() === null) {
            <h2 class="bb-title">Listen, and tap on the beat</h2>
            <p class="bb-sub">Tap anywhere or press <kbd>Space</kbd> {{ calTarget }} times, in time with the music you hear.</p>
            <p class="bb-cal-dots" aria-label="Taps">@for (i of calDots; track i) {<span [class.is-on]="i < calCount()"></span>}</p>
            @if (!calBeats()) {<p class="bb-source">Listening for the beat…</p>}
          } @else {
            <h2 class="bb-title">Your audio is {{ calResult()! > 0 ? '+' : '' }}{{ calResult() }} ms late</h2>
            <p class="bb-sub">Taps will be judged with this delay. Change it any time with the slider.</p>
            <div class="bb-row">
              <button type="button" class="bb-btn bb-btn--main" (click)="useCalibration()">Use it</button>
              <button type="button" class="bb-btn bb-btn--ghost" (click)="calibrate()">Again</button>
            </div>
          }
          <button type="button" class="bb-link" (click)="state.set('intro')">Back</button>
        </div>
      }
      @case ('results') {
        @if (results(); as r) {
          <header class="bb-results-head">
            <p class="bb-kicker">{{ r.complete ? 'Song dug up' : 'Round over' }} · {{ diffLabel(r.difficulty) }}</p>
            <p class="bb-results-song">{{ r.song }}</p>
          </header>
          <div class="bb-results" aria-live="polite">
            <p class="bb-results-score"><b>{{ r.score | number }}</b></p>
            @if (r.newBest) {<p class="bb-newbest"><i class="fa-solid fa-crown" aria-hidden="true"></i> New best</p>} @else if (r.best) {<p class="bb-results-best">Best {{ r.best | number }}</p>} @else if (!r.complete) {<p class="bb-results-best">Not saved: the song didn't finish</p>}
            <dl class="bb-results-stats">
              <div><dt>Accuracy</dt><dd>{{ r.accuracy }}%</dd></div>
              <div><dt>Best combo</dt><dd>{{ r.bestCombo }}</dd></div>
            </dl>
            <p class="bb-results-counts"><span><b>{{ r.perfect }}</b> perfect</span><span><b>{{ r.good }}</b> good</span><span><b>{{ r.miss }}</b> miss</span></p>
          </div>
          <div class="bb-results-actions">
            <div class="bb-row">
              <button type="button" class="bb-btn bb-btn--main bb-again" (click)="digAgain()"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i> Dig again</button>
              <button type="button" class="bb-btn bb-btn--ghost bb-next" (click)="nextSong()"><i class="fa-solid fa-forward-step" aria-hidden="true"></i> Next song</button>
            </div>
            <button type="button" class="bb-link" (click)="state.set(ui.isPlaying() ? 'intro' : 'idle')">Change difficulty</button>
          </div>
        }
      }
    }
    @if (state() === 'playing' && !ui.isPlaying()) {
      <div class="bb-panel bb-panel--paused">
        <h2 class="bb-title">The song is paused</h2>
        <button type="button" class="bb-btn bb-btn--main" (click)="play()"><i class="fa-solid fa-play" aria-hidden="true"></i> Play</button>
        <button type="button" class="bb-link" (click)="quit()">End the round</button>
      </div>
    }
  </div>`,
})
export class BoneBeatsComponent implements OnDestroy {
  protected readonly ui = inject(UiStateService);
  protected readonly game = inject(BoneBeatsService);
  private readonly player = inject(PlayerService);
  private readonly analysis = inject(AudioAnalysisService);
  private readonly storage = inject(StorageService);
  private readonly songs = inject(PlaySongService);
  private readonly nav = inject(NavigationService);
  private readonly views = inject(ViewService);
  private readonly zone = inject(NgZone);
  private readonly host: HTMLElement = inject(ElementRef).nativeElement;

  protected readonly diffs: { id: Difficulty; label: string; note: string }[] = [
    { id: 'easy', label: 'Easy', note: 'every 2nd beat' },
    { id: 'normal', label: 'Normal', note: 'every beat' },
    { id: 'hard', label: 'Hard', note: 'beats + hits' },
  ];
  protected readonly state = signal<GameState>('intro');
  protected readonly source = signal<AnalysisSource>('none');
  protected readonly results = signal<Results | null>(null);
  protected readonly hintGone = signal(false);
  protected readonly calCount = signal(0);
  protected readonly calResult = signal<number | null>(null);
  protected readonly calBeats = signal(false);
  protected readonly calTarget = CAL_TAPS;
  protected readonly calDots = Array.from({ length: CAL_TAPS }, (_, i) => i);
  private readonly readyAt = signal(0);
  protected readonly sourceLabel = computed(() => SOURCE_LABEL[this.source()]);
  protected readonly best = computed(() => {
    this.results();
    this.game.difficulty();
    return this.game.best(this.ui.nowSong() ? String(this.ui.nowSong()!.id) : '');
  });
  /** A real source is ready (or we waited long enough): the round can start. */
  protected readonly canStart = computed(() => this.analysis.ready() || this.readyAt() > 0);
  /** Quick picks when nothing plays: recent songs, then Marrow's own. */
  protected readonly picks = computed(() => {
    this.ui.nowSong();
    const all = this.storage.getSongsFromLS();
    const recent = [...this.storage.getPlaysongData()].reverse();
    const out: StoredSong[] = [];
    const add = (s?: StoredSong) => s && s.songName && !out.some((o) => String(o.id) === String(s.id)) && out.push(s);
    for (const id of recent.slice(0, 6)) if (out.length < 2) add(all.find((s) => String(s.id) === String(id)));
    for (const s of all) if (out.length < 4 && typeof s.id === 'number') add(s);
    return out.slice(0, 4);
  });
  protected readonly reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  private readonly engine = new BoneBeatsEngine();
  private renderer: BoneBeatsRenderer | null = null;
  private handle: AnalysisHandle | null = null;
  private scan: AnalysisHandle | null = null;
  private readonly clock = new PlaybackClock();
  private stage!: HTMLElement;
  private disc!: HTMLElement;
  private judgeEl!: HTMLElement;
  private raf = 0;
  private lastNow = 0;
  private onScreen = true;
  private size = { w: 0, h: 0 };
  private mood = '';
  private cleanup: (() => void)[] = [];

  // round
  private roundSong = '';
  private roundName = '';
  private roundFrom = 0;
  private chartSource: AnalysisSource = 'none';
  private chartAt = 0;
  private lastT = 0;
  private pendingStart: { id: string | null; not: string; at: number } | null = null;
  private flash = 0;
  private hitNow = false;
  private shown = { count: -1, score: -1, combo: -1, acc: -1 };

  // calibration
  private calDeltas: number[] = [];
  private calRejected: number[] = []; // research: taps that didn't count (ms off the nearest beat, or NaN: no beats yet)

  /** Read by the tests (test/bone-beats.mjs) and the research numbers: no DOM writes for them. */
  readonly stats = {
    frames: 0,
    running: false,
    drawMs: [] as number[],
    intervals: [] as number[],
    /** input event → handled (ms), input event → the next frame drawn with its feedback (ms) */
    inputMs: [] as number[],
    inputToFrameMs: [] as number[],
    judgements: [] as { j: string; delta: number; t: number }[],
    charts: 0,
    source: 'none' as AnalysisSource,
    state: () => this.state(),
    notes: () => this.engine.times(),
    noteStates: () => this.engine.notes.slice(0, this.engine.count).map((n) => n.state),
    round: () => ({ ...this.engine.stats, accuracy: this.engine.accuracy(), song: this.roundSong, difficulty: this.engine.difficulty, from: this.roundFrom }),
    results: () => this.results(),
    offset: () => this.game.offsetMs(),
    lead: () => LEAD[this.engine.difficulty],
    /** the heard playback time now (s) and the performance.now() at which a heard time will be reached */
    heard: () => this.clock.t - this.game.offsetMs() / 1000,
    perfAt: (t: number) => this.clock.perf + (t + this.game.offsetMs() / 1000 - this.clock.t) * 1000,
    drawn: () => this.renderer?.drawn,
    beats: () => this.handle?.beats().length ?? 0,
    beatList: () => this.handle?.beats() ?? [],
    calibration: () => ({ deltas: this.calDeltas.map((d) => Math.round(d * 1000)), rejected: this.calRejected.slice(), result: this.calResult() }),
    tempo: () => this.handle?.tempo() ?? null,
    disc: () => this.renderer && { x: this.renderer.cx, y: this.renderer.cy, r: this.renderer.discR },
  };

  private pendingInputs: number[] = []; // timeStamps of inputs waiting for their frame
  private beatCount = 0;
  private beatCountAt = 0;

  constructor() {
    (this.host as any).__bb = this.stats;
    afterNextRender(() => this.setup());
    // Not playing → offer a song; playing again → the intro (only between rounds)
    effect(() => {
      const playing = this.ui.isPlaying();
      const song = this.ui.nowSong();
      untracked(() => {
        const s = this.state();
        if (s === 'idle' && playing && song) this.state.set('intro');
        else if (s === 'intro' && !playing) this.state.set('idle');
        this.kick();
      });
    });
    // A new song while in the intro: wait for its analysis again (synthetic → precomputed in app mode)
    effect(() => {
      this.ui.nowSong();
      untracked(() => {
        this.readyAt.set(0);
        clearTimeout(this.readyTimer);
        this.readyTimer = setTimeout(() => this.readyAt.set(Date.now()), 20000); // never wait forever
      });
    });
    if (!this.ui.isPlaying()) this.state.set('idle');
  }
  private readyTimer: any = null;

  private setup(): void {
    const q = <T extends HTMLElement>(s: string) => this.host.querySelector<T>(s)!;
    this.stage = q('.bb-stage');
    this.disc = q('.bb-disc');
    this.judgeEl = q('.bb-judge');
    this.renderer = new BoneBeatsRenderer(q<HTMLCanvasElement>('.bb-bg'), q<HTMLCanvasElement>('.bb-fg'));
    this.renderer.reduced = this.reduced;
    this.renderer.viz.reduced = false; // the music wave stays (it's the game's backdrop); reduced = no shake, fewer particles
    this.handle = this.analysis.acquire();

    this.zone.runOutsideAngular(() => {
      const main = this.host.closest('.App__main-view') as HTMLElement | null;
      const ro = new ResizeObserver(() => this.measure());
      ro.observe(this.host);
      if (main) ro.observe(main);
      const io = new IntersectionObserver((e) => {
        this.onScreen = e[e.length - 1].isIntersecting;
        this.kick();
      });
      io.observe(this.stage);
      const onVis = () => this.kick();
      document.addEventListener('visibilitychange', onVis);
      // input: anywhere on the stage (not on its buttons / panels), and keys while the game is on screen
      const down = (e: PointerEvent) => {
        if (e.button > 0) return;
        const t = e.target as HTMLElement;
        if (t.closest('button, input, label, a')) return;
        if (this.state() !== 'calibrate' && t.closest('.bb-panel, .bb-results, .bb-results-actions')) return; // calibrating: the panel says "tap anywhere"
        this.input(e.timeStamp, e);
      };
      const keys = new Set([' ', 'f', 'j', 'd', 'k', 'arrowleft', 'arrowright']);
      const key = (e: KeyboardEvent) => {
        if (!this.visible()) return;
        const s = this.state();
        const t = e.target as HTMLElement;
        if (t?.matches?.('input, textarea, select, [contenteditable="true"]')) return;
        if (e.key === 'Escape' && (s === 'playing' || s === 'calibrate')) return this.zone.run(() => this.quit());
        if (!keys.has(e.key.toLowerCase()) || e.ctrlKey || e.metaKey || e.altKey) return;
        if (s !== 'playing' && s !== 'calibrate') return;
        e.preventDefault(); // no page scroll, no button "click" on Space
        if (e.type === 'keydown' && !e.repeat) this.input(e.timeStamp, e);
      };
      this.stage.addEventListener('pointerdown', down);
      window.addEventListener('keydown', key, true);
      window.addEventListener('keyup', key, true);
      this.cleanup.push(() => {
        ro.disconnect();
        io.disconnect();
        document.removeEventListener('visibilitychange', onVis);
        this.stage.removeEventListener('pointerdown', down);
        window.removeEventListener('keydown', key, true);
        window.removeEventListener('keyup', key, true);
      });
    });
    this.measure();
  }

  ngOnDestroy(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    clearTimeout(this.readyTimer);
    this.cleanup.forEach((f) => f());
    this.handle?.release();
    this.scan?.release();
    this.handle = this.scan = null;
  }

  // ---------- size / visibility ----------
  private measure(): void {
    if (!this.renderer || !this.stage) return;
    // fill the main view below the Back button (phones: above the player bar)
    const main = this.host.closest('.App__main-view') as HTMLElement | null;
    if (main) {
      const top = this.stage.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
      const h = Math.max(400, Math.round(main.clientHeight - top - 12));
      if (Math.abs(this.stage.offsetHeight - h) > 1) this.stage.style.height = `${h}px`;
    }
    const w = Math.round(this.stage.clientWidth), h = Math.round(this.stage.clientHeight);
    this.size = { w, h };
    if (!w || !h) return;
    this.renderer.resize(w, h, window.devicePixelRatio || 1);
    const r = this.renderer.discR;
    Object.assign(this.disc.style, { left: `${this.renderer.cx}px`, top: `${this.renderer.cy}px`, width: `${r * 2}px`, height: `${r * 2}px` });
    this.disc.style.setProperty('--disc-r', `${r}px`);
    this.judgeEl.style.top = `${Math.max(8, this.renderer.cy - r - 54)}px`;
    this.mood = '';
    this.kick();
  }

  private visible(): boolean {
    return this.onScreen && this.size.w > 0 && document.visibilityState === 'visible' && !this.host.closest('[hidden]');
  }

  private kick(): void {
    if (this.raf || !this.renderer || !this.visible()) return;
    this.zone.runOutsideAngular(() => (this.raf = requestAnimationFrame(this.frame)));
  }

  // ---------- buttons ----------
  protected play(): void {
    if (!this.player.getPlaybackTime().playing) this.nav.pauseButton();
  }

  protected pick(s: StoredSong): void {
    this.songs.playSong(s.id);
  }

  protected diffLabel(d: Difficulty): string {
    return this.diffs.find((x) => x.id === d)?.label || d;
  }

  /** Start a round on the song that's playing, from where it is now. */
  protected start(): void {
    const song = this.ui.nowSong();
    if (!song) return;
    (document.activeElement as HTMLElement | null)?.blur?.(); // Space must not press the button again
    this.engine.reset(this.game.difficulty());
    this.renderer?.clearEffects();
    this.roundSong = String(song.id);
    this.roundName = song.songName;
    this.roundFrom = this.player.getPlaybackTime().time;
    this.lastT = this.roundFrom;
    this.chartSource = 'none';
    this.chartAt = 0;
    this.pendingStart = null;
    this.game.ended = { at: 0, id: '' };
    this.results.set(null);
    this.hintGone.set(false);
    this.shown = { count: -1, score: -1, combo: -1, acc: -1 };
    this.state.set('playing');
    setTimeout(() => this.hintGone.set(true), 4000);
    this.kick();
  }

  protected quit(): void {
    if (this.state() === 'calibrate') return this.state.set('intro');
    if (this.state() === 'playing') this.finish(false);
  }

  protected digAgain(): void {
    const id = this.results()?.songId || this.roundSong;
    const now = this.ui.nowSong();
    if (now && String(now.id) === id) {
      this.player.replay(); // from 0
      this.start();
    } else {
      this.pendingStart = { id, not: '', at: performance.now() };
      this.songs.playSong(isNaN(+id) ? id : +id);
      this.state.set('intro');
    }
    this.kick();
  }

  protected nextSong(): void {
    const id = this.results()?.songId || this.roundSong;
    const now = this.ui.nowSong();
    if (now && String(now.id) === id) {
      this.pendingStart = { id: null, not: id, at: performance.now() };
      this.nav.nextFromUser();
      this.state.set('intro');
    } else this.start(); // the song already moved on by itself: play that one
    this.kick();
  }

  // ---------- calibration ----------
  protected calibrate(): void {
    this.calDeltas = [];
    this.calRejected = [];
    this.calCount.set(0);
    this.calResult.set(null);
    this.state.set('calibrate');
    (document.activeElement as HTMLElement | null)?.blur?.();
    this.kick();
  }

  protected useCalibration(): void {
    const v = this.calResult();
    if (v !== null) this.game.setOffset(v);
    this.state.set('intro');
  }

  /** A calibration tap, compared with the nearest beat the analysis knows at that moment (live / synthetic grids
   *  are periodic, so they're extended backwards too). The median of 8 taps is the delay: robust against a live
   *  tempo estimate that still re-phases early in a song. */
  private calTap(stamp: number): void {
    const beats = this.handle?.beats() || [];
    if (beats.length < 4) return void this.calRejected.push(NaN);
    const t = this.clock.at(stamp);
    let d: number;
    if (this.source() !== 'precomputed') {
      const len = beats[1] - beats[0];
      d = t - (beats[0] + Math.round((t - beats[0]) / len) * len);
    } else {
      d = Infinity;
      for (const b of beats) if (Math.abs(t - b) < Math.abs(d)) d = t - b;
    }
    this.calDeltas.push(d);
    const count = this.calDeltas.length;
    this.zone.run(() => {
      this.calCount.set(count);
      if (count < CAL_TAPS) return;
      const sorted = [...this.calDeltas].sort((a, b) => a - b);
      const median = (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
      this.calResult.set(Math.max(-150, Math.min(150, Math.round((median * 1000) / 5) * 5)));
    });
  }

  // ---------- input ----------
  private input(stamp: number, e: Event): void {
    const s = this.state();
    if (s === 'calibrate') {
      if (this.calResult() === null) this.calTap(stamp);
      return;
    }
    if (s !== 'playing' || !this.clock.playing) return;
    if (e.type === 'pointerdown') e.preventDefault();
    this.clock.read(this.player.getPlaybackTime(), performance.now());
    const heard = this.clock.at(stamp) - this.game.offsetMs() / 1000;
    const n = this.engine.tap(heard);
    this.push(this.stats.inputMs, performance.now() - stamp);
    this.pendingInputs.push(stamp);
    if (n) this.feedback(n);
    this.kick();
  }

  private feedback(n: Note): void {
    const j = n.state === NoteState.Perfect ? 'perfect' : n.state === NoteState.Good ? 'good' : 'miss';
    this.stats.judgements.push({ j, delta: Math.round(n.delta * 1000), t: +n.t.toFixed(3) });
    if (this.stats.judgements.length > 600) this.stats.judgements.shift();
    const now = performance.now();
    if (j === 'miss') this.missed(n);
    else {
      this.renderer?.hit(n.angle, n.color, j === 'perfect' ? 1 : 0.6, now);
      this.flash = j === 'perfect' ? 1 : 0.65;
      this.hitNow = true;
    }
    this.showJudge(j, n.delta);
  }

  private missed(n: Note): void {
    this.renderer?.miss(n.angle, performance.now());
    if (!this.reduced) this.stage.animate([{ transform: 'translate(0, 0)' }, { transform: 'translate(-4px, 2px)' }, { transform: 'translate(3px, -2px)' }, { transform: 'translate(0, 0)' }], { duration: 200, easing: 'ease-out' });
  }

  private showJudge(j: string, delta: number): void {
    const el = this.judgeEl;
    el.textContent = j === 'perfect' ? 'Perfect' : j === 'good' ? (delta < 0 ? 'Good · early' : 'Good · late') : 'Miss';
    el.dataset['j'] = j;
    el.getAnimations().forEach((a) => a.cancel());
    el.animate(
      this.reduced
        ? [{ opacity: 1 }, { opacity: 0 }]
        : [{ opacity: 0, transform: 'translate(-50%, 6px) scale(0.9)' }, { opacity: 1, transform: 'translate(-50%, 0) scale(1)', offset: 0.18 }, { opacity: 0, transform: 'translate(-50%, -10px) scale(1)' }],
      { duration: 520, easing: 'ease-out', fill: 'forwards' },
    );
  }

  // ---------- the round ----------
  /** Build / refresh the chart from the analysis (once per source; live: every 0.5 s as the tempo estimate settles). */
  private chart(source: AnalysisSource, heard: number, now: number): void {
    const live = source === 'live';
    if (source === this.chartSource && !(live && now - this.chartAt > 500) && !(this.engine.count === 0 && now - this.chartAt > 500)) return;
    this.chartAt = now;
    const beats = this.handle!.beats();
    if (!beats.length) return;
    const lead = LEAD[this.engine.difficulty];
    const end = this.game.duration || beats[beats.length - 1] + 1;
    let onsetAt: ((t: number) => number) | undefined;
    if (source === 'precomputed' && this.engine.difficulty === 'hard') {
      this.scan ??= this.analysis.acquire();
      onsetAt = (t) => this.scan!.frame(t).onset;
    }
    const from = Math.max(this.roundFrom, heard) + lead * 0.95; // new comets always start at the edge
    const times = buildChart(beats, this.engine.difficulty, from, end, onsetAt);
    this.scan?.release();
    this.scan = null;
    this.engine.setChart(times, from);
    this.chartSource = source;
    this.stats.charts++;
  }

  private finish(complete: boolean): void {
    const st = this.engine.stats;
    const acc = this.engine.accuracy();
    const key = this.roundSong;
    const newBest = complete && st.perfect + st.good > 0 ? this.game.save(key, st.score, acc) : false;
    this.zone.run(() => {
      this.results.set({
        score: st.score,
        accuracy: acc,
        bestCombo: st.bestCombo,
        perfect: st.perfect,
        good: st.good,
        miss: st.miss,
        complete,
        newBest,
        best: this.game.best(key)?.best || 0,
        song: this.roundName,
        songId: key,
        difficulty: this.engine.difficulty,
      });
      this.state.set('results');
    });
    this.kick();
  }

  // ---------- the frame ----------
  private readonly bands = new Float32Array(BANDS);
  private readonly smooth = new Float32Array(BANDS);
  private energy = 0;
  private musicBeat = 0;
  private readonly view: VizFrame = { source: 'none', energy: 0, beat: 0, onset: false };

  private readonly frame = (now: number): void => {
    this.raf = 0;
    if (!this.renderer || !this.handle || !this.visible()) {
      this.stats.running = false;
      this.lastNow = 0;
      return;
    }
    const t0 = performance.now();
    const dt = this.lastNow ? Math.min(0.1, (now - this.lastNow) / 1000) : 1 / 60;
    if (this.lastNow && this.stats.running) this.push(this.stats.intervals, now - this.lastNow);
    this.lastNow = now;
    this.readMood();
    const raw = this.player.getPlaybackTime();
    const t = this.clock.read(raw, t0);
    const heard = t - this.game.offsetMs() / 1000;
    const f = this.handle.frame();
    if (f.source !== this.stats.source) {
      this.stats.source = f.source;
      this.zone.run(() => this.source.set(f.source));
    }
    const state = this.state();

    // shape the music for the eye (as the visualizer does): fast rise, slow fall
    const rise = 1 - Math.exp(-dt * 30), fall = 1 - Math.exp(-dt * 7);
    let sum = 0;
    for (let i = 0; i < BANDS; i++) {
      const v = f.bands[i], s = this.smooth[i];
      sum += this.bands[i] = this.smooth[i] = s + (v - s) * (v > s ? rise : fall);
    }
    const level = f.source === 'none' ? 0 : Math.min(1, (sum / BANDS) * 1.6);
    this.energy += (level - this.energy) * (1 - Math.exp(-dt * 6));
    this.musicBeat = f.beat ? 1 : this.musicBeat * Math.exp(-dt * 5.5);
    this.flash *= Math.exp(-dt * 6);

    if (this.pendingStart) this.checkPendingStart(raw.playing);

    if (state === 'playing') {
      const song = this.ui.nowSong();
      const id = song ? String(song.id) : '';
      const ended = this.game.ended.at > now - 4000 && this.game.ended.at > 0;
      if (id !== this.roundSong) {
        // the song ended (and the next one started) or was changed somewhere else
        this.finish(ended || this.lastT > (this.game.duration || 1e9) - 3);
      } else if (ended && this.game.ended.id === this.roundSong && this.lastT > 5) {
        this.game.ended = { at: 0, id: '' };
        this.finish(true);
      } else if (raw.playing) {
        if (t < this.lastT - 1.5) {
          // went back (seek, replay): a fresh round from here
          this.roundFrom = t;
          this.engine.reset(this.engine.difficulty);
          this.chartSource = 'none';
        } else if (t > this.lastT + 1) {
          this.engine.skipBetween(this.lastT - this.game.offsetMs() / 1000, heard + WINDOW.good); // seeked / page was hidden: not the player's fault
        }
        this.lastT = t;
        this.chart(f.source, heard, now);
        this.engine.update(heard, (n) => this.feedback(n));
      }
    } else if (now - this.beatCountAt > 500) {
      // between rounds: how many beats the analysis knows (beats() builds a list: not every frame)
      this.beatCountAt = now;
      this.beatCount = this.handle.beats().length;
      const has = this.beatCount >= 4;
      if (state === 'calibrate' && has !== this.calBeats()) this.zone.run(() => this.calBeats.set(has));
    }

    // draw
    const view = this.view;
    view.source = f.source;
    view.energy = this.energy;
    view.beat = Math.max(this.flash, 0.3 * this.musicBeat);
    view.onset = this.hitNow;
    this.hitNow = false;
    if (state === 'results') {
      this.renderer.drawResults(dt, this.results()?.accuracy ?? 0);
    } else {
      const playing = state === 'playing';
      const from = playing ? this.engine.firstVisible(heard) : 0;
      this.renderer.draw(this.bands, view, this.engine.notes, from, playing ? this.engine.count : 0, heard, LEAD[this.engine.difficulty], dt, raw.playing, now);
    }
    this.hud(state);
    // centre disc pulse on hits (transform only)
    const scale = this.reduced ? 1 : 1 + 0.04 * this.flash;
    this.disc.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(3)})`;

    this.stats.frames++;
    this.push(this.stats.drawMs, performance.now() - t0);
    if (this.pendingInputs.length) {
      const drawn = performance.now(); // the frame with the tap's feedback is drawn (handed to the compositor next)
      for (const s of this.pendingInputs) this.push(this.stats.inputToFrameMs, drawn - s);
      this.pendingInputs.length = 0;
    }
    // keep going while there's something moving: playing music, a round, results (unless reduced), effects fading
    const keep = raw.playing || (state === 'results' && !this.reduced) || this.energy > 0.01 || this.flash > 0.02;
    this.stats.running = keep;
    if (keep) this.raf = requestAnimationFrame(this.frame);
    else this.lastNow = 0;
  };

  private checkPendingStart(playing: boolean): void {
    const p = this.pendingStart!;
    const song = this.ui.nowSong();
    const id = song ? String(song.id) : '';
    if (performance.now() - p.at > 20000) return void (this.pendingStart = null);
    const right = p.id ? id === p.id : id && id !== p.not;
    // the new song plays from its start, and its best analysis is ready (or it's taking long: start anyway)
    if (right && playing && this.player.getPlaybackTime().time < 15 && (this.analysis.ready() || performance.now() - p.at > 8000)) {
      this.pendingStart = null;
      this.zone.run(() => this.start());
    }
  }

  private hud(state: GameState): void {
    const st = this.engine.stats;
    const count = state === 'playing' || state === 'results' ? st.pending : this.beatCount;
    const sh = this.shown;
    if (count !== sh.count) {
      sh.count = count;
      const el = this.disc.firstElementChild as HTMLElement;
      el.textContent = String(count);
      (el.nextElementSibling as HTMLElement).textContent = state === 'playing' || state === 'results' ? 'bones left' : 'beats';
    }
    if (state !== 'playing') return;
    if (st.score !== sh.score) {
      sh.score = st.score;
      const el = this.host.querySelector('.bb-score');
      if (el) el.textContent = st.score.toLocaleString();
    }
    if (st.combo !== sh.combo) {
      sh.combo = st.combo;
      const el = this.host.querySelector('.bb-combo');
      if (el) el.textContent = String(st.combo);
      const m = this.host.querySelector('.bb-mult');
      const mult = this.engine.multiplier();
      if (m) m.textContent = mult > 1 ? `combo · ×${mult}` : 'combo';
    }
    const acc = this.engine.accuracy();
    if (acc !== sh.acc) {
      sh.acc = acc;
      const el = this.host.querySelector('.bb-acc');
      if (el) el.textContent = `${acc}%`;
    }
  }

  private readMood(): void {
    const mood = document.body.dataset['mood'] || '';
    if (mood === this.mood) return;
    this.mood = mood;
    const cs = getComputedStyle(document.body);
    this.renderer!.setColors(cs.getPropertyValue('--mood-accent').trim() || '#b07cff', cs.getPropertyValue('--mood-glow').trim() || 'rgba(176, 124, 255, 0.9)');
  }

  private push(list: number[], v: number): void {
    list.push(Math.round(v * 100) / 100);
    if (list.length > 1200) list.splice(0, list.length - 1200);
  }
}
