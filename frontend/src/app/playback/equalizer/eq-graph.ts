// The equalizer's Web Audio chain, inserted between the shared graph's input and output (core/audio-route.ts):
//
//   input → headroom → [bands: lowshelf · peaking … · highshelf] → bass (lowshelf 90 Hz + peaking 55 Hz)
//         → virtualizer (mid/side: side widened, bass kept centred, a short delayed side copy for depth)
//         → 8D (eight-d.ts: the song circles around the head; built only while on, crossfaded in / out)
//         → volume boost (gain) → limiter (dry / compressor crossfade) → post gain → soft clipper
//         → balance (stereo up-mix → splitter → left gain / right gain → merger → guard limiter, only engaged
//           when an ear is above 100 %) → output
//
// Every switch is a parameter change (smoothed with setTargetAtTime, no clicks; see below for the bypasses),
// except the master switch, which connects input → balance directly (no equalizer / effects in between) when off.
// The balance stage is always in the routed path (at 100 % / 100 % it is an exact pass-through), so balance works
// with the equalizer on or off.
//
// Only what changes the sound is computed (2026-12-27, phone: "the sound breaks up while the app is in the background,
// pause / play fixes it for a while", equalizer on): a branch whose level is 0 (limiter's dry or compressed side,
// virtualizer side, balance guard) is disconnected, and stages that are an exact pass-through right now (bands all
// at 0 dB, bass 0, balance 100 % / 100 %) are bypassed. Swaps happen only while both ways sound the same (a stage
// is bypassed once its gains have ramped to neutral, SETTLE_MS later; it is put back BEFORE its gains move), so no
// click. Fewer nodes = less work for the audio thread, which Android starves when the app is in the background.
import { BAND_FREQS, E8Settings, EqSettings } from './eq-model';
import { EightD } from './eight-d';

const RAMP = 0.03; // s, time constant of every parameter change
const SETTLE_MS = 250; // a ramp to neutral is over (≈ 8 time constants) → the stage may be bypassed
const E8_FADE = 0.2; // s, crossfade when 8D switches on / off
const dbToGain = (db: number) => Math.pow(10, db / 20);

export class EqGraph {
  private readonly ctx: AudioContext;
  private readonly input: AudioNode;
  private readonly output: AudioNode;
  private readonly head: GainNode;
  private filters: BiquadFilterNode[] = [];
  private readonly bandsOut: GainNode;
  private readonly bassShelf: BiquadFilterNode;
  private readonly bassPeak: BiquadFilterNode;
  private readonly sideWide: GainNode;
  private readonly sideDepth: GainNode;
  private readonly boost: GainNode;
  private readonly dry: GainNode;
  private readonly wet: GainNode;
  private readonly comp: DynamicsCompressorNode;
  private readonly post: GainNode;
  private readonly clip: WaveShaperNode;
  private readonly balIn: GainNode;
  /** before the balance stage: the equalizer's end (master on) or the input (master off) */
  private readonly pre: GainNode;
  private readonly bMerge: ChannelMergerNode;
  private readonly split: ChannelSplitterNode;
  private readonly sideL: GainNode;
  private readonly sideR: GainNode;
  /** edges / stages wired right now (edge: connected unless `off` waits; stage: `on` = computed, false = bypassed) */
  private readonly edges = new Map<string, { off: any; on?: boolean | null }>();
  private readonly earL: GainNode;
  private readonly earR: GainNode;
  private readonly guardDry: GainNode;
  private readonly guardWet: GainNode;
  private readonly guard: DynamicsCompressorNode;
  private readonly e8In: GainNode;
  private readonly e8Dry: GainNode;
  private readonly e8Wet: GainNode;
  private e8: EightD | null = null;
  private e8Off: any = null;
  private bandCount = 0;
  private wired: boolean | null = null;
  private ears = { left: 1, right: 1 };
  private solo: 'left' | 'right' | null = null;

  constructor(ctx: AudioContext, input: AudioNode, output: AudioNode) {
    this.ctx = ctx;
    this.input = input;
    this.output = output;
    this.head = ctx.createGain();
    // stereo from here on (the virtualizer's splitter reads channels 'discrete': a mono source would be left-only)
    this.head.channelCount = 2;
    this.head.channelCountMode = 'explicit';
    this.head.channelInterpretation = 'speakers';
    this.bandsOut = ctx.createGain();

    // bass boost
    this.bassShelf = ctx.createBiquadFilter();
    this.bassShelf.type = 'lowshelf';
    this.bassShelf.frequency.value = 90;
    this.bassPeak = ctx.createBiquadFilter();
    this.bassPeak.type = 'peaking';
    this.bassPeak.frequency.value = 55;
    this.bassPeak.Q.value = 0.9;
    this.bassShelf.gain.value = 0;
    this.bassPeak.gain.value = 0;
    this.bassShelf.connect(this.bassPeak); // (bandsOut → bass filters, or straight to split: stage 'bass')

    // virtualizer: L = mid + side·k, R = mid − side·k, computed as identity + an extra side path (k − 1), so 0 % is
    // exactly the original. The extra side is high-passed (bass stays centred, no boom) + a 12 ms delayed copy.
    const split = (this.split = ctx.createChannelSplitter(2));
    const merge = ctx.createChannelMerger(2);
    this.bassPeak.connect(split);
    split.connect(merge, 0, 0);
    split.connect(merge, 1, 1);
    const sideL = (this.sideL = ctx.createGain());
    sideL.gain.value = 0.5;
    const sideR = (this.sideR = ctx.createGain());
    sideR.gain.value = -0.5;
    const side = ctx.createGain();
    // (split → sideL / sideR: connected only while the virtualizer is on, see apply())
    sideL.connect(side);
    sideR.connect(side);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 180;
    side.connect(hp);
    this.sideWide = ctx.createGain();
    this.sideWide.gain.value = 0;
    hp.connect(this.sideWide);
    const delay = ctx.createDelay(0.05);
    delay.delayTime.value = 0.012;
    this.sideDepth = ctx.createGain();
    this.sideDepth.gain.value = 0;
    hp.connect(delay).connect(this.sideDepth);
    const extra = ctx.createGain();
    this.sideWide.connect(extra);
    this.sideDepth.connect(extra);
    const neg = ctx.createGain();
    neg.gain.value = -1;
    extra.connect(merge, 0, 0);
    extra.connect(neg).connect(merge, 0, 1);

    // 8D: e8In → dry → boost while off; while on the EightD stage sits next to it and the two are crossfaded (the dry
    // edge is disconnected once silent; the stage is built on demand and stopped + dropped when switched off)
    this.boost = ctx.createGain();
    this.e8In = ctx.createGain();
    this.e8Dry = ctx.createGain();
    this.e8Wet = ctx.createGain();
    this.e8Wet.gain.value = 0;
    merge.connect(this.e8In);
    this.e8Dry.connect(this.boost);
    this.e8Wet.connect(this.boost);
    this.edge('e8dry', true, this.e8In, this.e8Dry);

    // volume boost → limiter (crossfade dry / compressed) → post gain → soft clipper
    this.dry = ctx.createGain();
    this.wet = ctx.createGain();
    this.comp = ctx.createDynamicsCompressor();
    this.post = ctx.createGain();
    // (boost → dry / boost → comp: only the side that is heard is connected, see apply())
    this.dry.connect(this.post);
    this.comp.connect(this.wet).connect(this.post);
    this.clip = ctx.createWaveShaper();
    this.clip.curve = softClipCurve();
    this.clip.oversample = '2x';
    this.post.connect(this.clip);

    // balance: up-mix to stereo first (a mono source would otherwise land in the left ear only: the splitter reads
    // channels 'discrete'), then one gain per ear. Levels above 100 % go through a guard limiter (no clipping).
    this.pre = ctx.createGain();
    this.balIn = ctx.createGain();
    this.balIn.channelCount = 2;
    this.balIn.channelCountMode = 'explicit';
    this.balIn.channelInterpretation = 'speakers';
    const bSplit = ctx.createChannelSplitter(2);
    const bMerge = (this.bMerge = ctx.createChannelMerger(2));
    this.earL = ctx.createGain();
    this.earR = ctx.createGain();
    this.balIn.connect(bSplit);
    bSplit.connect(this.earL, 0).connect(bMerge, 0, 0);
    bSplit.connect(this.earR, 1).connect(bMerge, 0, 1);
    this.guardDry = ctx.createGain();
    this.guardWet = ctx.createGain();
    this.guardWet.gain.value = 0;
    this.guard = ctx.createDynamicsCompressor();
    this.guard.threshold.value = -1;
    this.guard.knee.value = 0;
    this.guard.ratio.value = 20;
    this.guard.attack.value = 0.002;
    this.guard.release.value = 0.12;
    bMerge.connect(this.guardDry).connect(this.output);
    const guardClip = ctx.createWaveShaper(); // the compressor's attack lets a few samples through: never above 1
    guardClip.curve = softClipCurve();
    guardClip.oversample = '2x';
    // (bMerge → guard: only while an ear is above 100 %, see applyEars())
    this.guard.connect(guardClip).connect(this.guardWet).connect(this.output);
  }

  /** Connect an edge now, or disconnect it once its ramp to silence is over (SETTLE_MS). */
  private edge(key: string, on: boolean, from: AudioNode, to: AudioNode, output = 0): void {
    const e = this.edges.get(key);
    if (on) {
      if (e) return void (clearTimeout(e.off), (e.off = null));
      from.connect(to, output);
      this.edges.set(key, { off: null });
      return;
    }
    if (!e || e.off) return;
    e.off = setTimeout(() => {
      if (this.edges.get(key) !== e) return;
      this.edges.delete(key);
      try {
        from.disconnect(to, output);
      } catch {}
    }, SETTLE_MS);
  }

  /** A stage that is either computed (`on`) or bypassed: on switches at once (its params are still neutral and
   *  ramp after the swap), off waits until they have ramped to neutral. Both edges change in the same task. */
  private stage(key: string, on: boolean, from: AudioNode, through: AudioNode, to: AudioNode): void {
    const e = this.edges.get(key) ?? { off: null as any, on: null as boolean | null };
    this.edges.set(key, e);
    const swap = (v: boolean) => {
      if (e.on === v) return;
      const was = e.on;
      e.on = v;
      if (was !== null && was !== undefined) {
        try {
          from.disconnect(was ? through : to);
        } catch {}
      }
      from.connect(v ? through : to);
    };
    clearTimeout(e.off);
    e.off = null;
    if (on || e.on === null) return swap(on);
    if (e.on) e.off = setTimeout(() => swap(false), SETTLE_MS);
  }

  /** Apply settings (smoothly). Rebuilds only the band filters when the band count changes. */
  apply(s: EqSettings): void {
    const t = this.ctx.currentTime;
    const set = (p: AudioParam, v: number) => p.setTargetAtTime(v, t, RAMP);
    this.wire(s.on);
    if (this.bandCount !== s.bands) this.buildBands(s.bands);
    const eq = s.eqOn;
    let maxBoost = 0;
    this.filters.forEach((f, i) => {
      const g = eq ? s.gains[i] ?? 0 : 0;
      maxBoost = Math.max(maxBoost, g);
      set(f.gain, g);
    });
    const bass = s.bassOn ? s.bass / 100 : 0;
    set(this.bassShelf.gain, bass * 10);
    set(this.bassPeak.gain, bass * 4);
    const virt = s.virtOn ? s.virt / 100 : 0;
    set(this.sideWide.gain, virt * 1.4);
    set(this.sideDepth.gain, virt * 0.35);
    // headroom: boosts are made from a lower level, so the chain doesn't clip before the limiter
    const headroom = -(maxBoost * 0.5 + bass * 4);
    set(this.head.gain, dbToGain(headroom));
    const boostDb = s.boostOn ? (s.boost / 100) * 12 : 0;
    set(this.boost.gain, dbToGain(boostDb - headroom * (s.limiter.on ? 1 : 0.6)));
    const l = s.limiter;
    set(this.comp.threshold, l.threshold);
    set(this.comp.ratio, l.ratio);
    set(this.comp.knee, 3);
    set(this.comp.attack, l.attack / 1000);
    set(this.comp.release, l.release / 1000);
    set(this.dry.gain, l.on ? 0 : 1);
    set(this.wet.gain, l.on ? 1 : 0);
    // computed only while heard (see the top of the file)
    this.edge('dry', !l.on, this.boost, this.dry);
    this.edge('comp', l.on, this.boost, this.comp);
    this.edge('sideL', virt > 0, this.split, this.sideL, 0);
    this.edge('sideR', virt > 0, this.split, this.sideR, 1);
    this.stage('bands', this.filters.some((_, i) => Math.abs(eq ? s.gains[i] ?? 0 : 0) >= 0.01), this.head, this.filters[0], this.bandsOut);
    this.stage('bass', bass > 0, this.bandsOut, this.bassShelf, this.split);
    set(this.post.gain, dbToGain(l.on ? l.postGain : 0));
    this.applyE8(s.e8, !!(s.on && s.e8?.on)); // (settings from before 8D have no e8)
    this.ears = { left: s.balance.left / 100, right: s.balance.right / 100 };
    this.applyEars();
  }

  /** 8D on / off (crossfaded, level-matched) and its settings. */
  private applyE8(cfg: E8Settings, on: boolean): void {
    const t = this.ctx.currentTime;
    const fade = (p: AudioParam, v: number) => {
      p.cancelScheduledValues(t);
      p.setValueAtTime(p.value, t);
      p.linearRampToValueAtTime(v, t + E8_FADE);
    };
    if (on) {
      clearTimeout(this.e8Off);
      this.e8Off = null;
      if (this.e8) return this.e8.set(cfg);
      this.e8 = new EightD(this.ctx, cfg);
      this.e8In.connect(this.e8.input);
      this.e8.output.connect(this.e8Wet);
      this.edge('e8dry', true, this.e8In, this.e8Dry);
      fade(this.e8Wet.gain, 1);
      fade(this.e8Dry.gain, 0);
      this.edge('e8dry', false, this.e8In, this.e8Dry); // disconnected SETTLE_MS later (the fade is over by then)
      this.edges.set('e8', { off: null, on: true });
      return;
    }
    if (!this.e8 || this.e8Off) return;
    this.edge('e8dry', true, this.e8In, this.e8Dry);
    fade(this.e8Wet.gain, 0);
    fade(this.e8Dry.gain, 1);
    const stage = this.e8;
    this.e8Off = setTimeout(() => {
      this.e8Off = null;
      if (this.e8 !== stage) return;
      this.e8 = null;
      stage.stop();
      try {
        this.e8In.disconnect(stage.input);
      } catch {}
      this.edges.delete('e8');
    }, SETTLE_MS);
  }

  /** Where the 8D turn is now (0 … 1), null = 8D not running. */
  e8Phase(): number | null {
    return this.e8 && !this.e8Off ? this.e8.phase() : null;
  }

  /** "Test left / right": only one ear for a moment (null = both again). */
  soloEar(side: 'left' | 'right' | null): void {
    this.solo = side;
    this.applyEars();
  }

  private applyEars(): void {
    const t = this.ctx.currentTime;
    const { left, right } = this.ears;
    this.earL.gain.setTargetAtTime(this.solo === 'right' ? 0 : left, t, RAMP);
    this.earR.gain.setTargetAtTime(this.solo === 'left' ? 0 : right, t, RAMP);
    const hot = Math.max(left, right) > 1.001;
    this.guardDry.gain.setTargetAtTime(hot ? 0 : 1, t, RAMP);
    this.guardWet.gain.setTargetAtTime(hot ? 1 : 0, t, RAMP);
    this.edge('guard', hot, this.bMerge, this.guard);
    const even = this.solo === null && Math.abs(left - 1) < 0.001 && Math.abs(right - 1) < 0.001;
    this.stage('balance', !even, this.pre, this.balIn, this.output);
  }

  /** Test hook: the values the chain uses right now. */
  snapshot() {
    return {
      wired: this.wired,
      bands: this.filters.map((f) => ({ type: f.type, hz: f.frequency.value, gain: +f.gain.value.toFixed(2), q: +f.Q.value.toFixed(2) })),
      bass: +this.bassShelf.gain.value.toFixed(2),
      virt: +this.sideWide.gain.value.toFixed(3),
      boost: +this.boost.gain.value.toFixed(3),
      limiter: { wet: +this.wet.gain.value.toFixed(2), threshold: this.comp.threshold.value, ratio: this.comp.ratio.value, reduction: +this.comp.reduction.toFixed(2) },
      post: +this.post.gain.value.toFixed(3),
      balance: { left: +this.earL.gain.value.toFixed(3), right: +this.earR.gain.value.toFixed(3), guard: +this.guardWet.gain.value.toFixed(2), solo: this.solo },
      e8: { running: !!this.e8, wet: +this.e8Wet.gain.value.toFixed(3), dry: +this.e8Dry.gain.value.toFixed(3), phase: this.e8Phase() },
      ctx: this.ctx.state,
      /** connected / computed right now (bypassed stages and silent branches: false) */
      edges: Object.fromEntries([...this.edges].map(([k, e]) => [k, e.on === undefined ? !e.off : !!e.on])),
    };
  }

  private wire(on: boolean): void {
    if (this.wired === on) return;
    this.wired = on;
    try {
      this.input.disconnect();
    } catch {}
    try {
      this.clip.disconnect();
    } catch {}
    if (on) {
      this.input.connect(this.head);
      this.clip.connect(this.pre);
    } else {
      this.input.connect(this.pre); // master off: only the balance (bypassed at 100 % / 100 %)
    }
  }

  private buildBands(count: number): void {
    const freqs = BAND_FREQS[count as 5 | 10 | 12];
    // the head's edge into the bands (stage 'bands') points at the old first filter: start that stage over
    try {
      this.head.disconnect();
    } catch {}
    const st = this.edges.get('bands');
    if (st) clearTimeout(st.off);
    this.edges.delete('bands');
    for (const f of this.filters) f.disconnect();
    this.filters = freqs.map((hz, i) => {
      const f = this.ctx.createBiquadFilter();
      f.type = i === 0 ? 'lowshelf' : i === freqs.length - 1 ? 'highshelf' : 'peaking';
      f.frequency.value = hz;
      // Q from the spacing to the neighbours (≈ one band wide)
      const ratio = freqs[Math.min(freqs.length - 1, i + 1)] / freqs[Math.max(0, i - 1)];
      const octaves = Math.log2(ratio) / (i === 0 || i === freqs.length - 1 ? 1 : 2);
      f.Q.value = f.type === 'peaking' ? Math.min(4, Math.max(0.5, Math.sqrt(Math.pow(2, octaves)) / (Math.pow(2, octaves) - 1))) : 0.7;
      f.gain.value = 0;
      return f;
    });
    let node: AudioNode = this.filters[0];
    for (const f of this.filters.slice(1)) node = node.connect(f);
    node.connect(this.bandsOut); // (head → first filter or → bandsOut: stage 'bands' in apply())
    this.bandCount = count;
  }
}

/** Identity up to 0.8, then a smooth knee that never exceeds 1 (a last guard against harsh digital clipping). */
function softClipCurve(): Float32Array<ArrayBuffer> {
  const n = 2048;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const a = Math.abs(x);
    const y = a <= 0.8 ? a : 0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2);
    curve[i] = Math.sign(x) * y;
  }
  return curve;
}
