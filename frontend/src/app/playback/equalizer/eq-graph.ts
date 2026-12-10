// The equalizer's Web Audio chain, inserted between the shared graph's input and output (core/audio-route.ts):
//
//   input → headroom → [bands: lowshelf · peaking … · highshelf] → bass (lowshelf 90 Hz + peaking 55 Hz)
//         → virtualizer (mid/side: side widened, bass kept centred, a short delayed side copy for depth)
//         → volume boost (gain) → limiter (dry / compressor crossfade) → post gain → soft clipper
//         → balance (stereo up-mix → splitter → left gain / right gain → merger → guard limiter, only engaged
//           when an ear is above 100 %) → output
//
// Every switch is a parameter change (smoothed with setTargetAtTime, no clicks, no reconnecting while playing),
// except the master switch, which connects input → balance directly (no equalizer / effects in between) when off.
// The balance stage is always in the routed path (at 100 % / 100 % it is an exact pass-through), so balance works
// with the equalizer on or off.
import { BAND_FREQS, EqSettings } from './eq-model';

const RAMP = 0.03; // s, time constant of every parameter change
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
  private readonly earL: GainNode;
  private readonly earR: GainNode;
  private readonly guardDry: GainNode;
  private readonly guardWet: GainNode;
  private readonly guard: DynamicsCompressorNode;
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
    this.bandsOut.connect(this.bassShelf).connect(this.bassPeak);

    // virtualizer: L = mid + side·k, R = mid − side·k, computed as identity + an extra side path (k − 1), so 0 % is
    // exactly the original. The extra side is high-passed (bass stays centred, no boom) + a 12 ms delayed copy.
    const split = ctx.createChannelSplitter(2);
    const merge = ctx.createChannelMerger(2);
    this.bassPeak.connect(split);
    split.connect(merge, 0, 0);
    split.connect(merge, 1, 1);
    const sideL = ctx.createGain();
    sideL.gain.value = 0.5;
    const sideR = ctx.createGain();
    sideR.gain.value = -0.5;
    const side = ctx.createGain();
    split.connect(sideL, 0);
    split.connect(sideR, 1);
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

    // volume boost → limiter (crossfade dry / compressed) → post gain → soft clipper
    this.boost = ctx.createGain();
    merge.connect(this.boost);
    this.dry = ctx.createGain();
    this.wet = ctx.createGain();
    this.comp = ctx.createDynamicsCompressor();
    this.post = ctx.createGain();
    this.boost.connect(this.dry).connect(this.post);
    this.boost.connect(this.comp).connect(this.wet).connect(this.post);
    this.clip = ctx.createWaveShaper();
    this.clip.curve = softClipCurve();
    this.clip.oversample = '2x';
    this.post.connect(this.clip);

    // balance: up-mix to stereo first (a mono source would otherwise land in the left ear only: the splitter reads
    // channels 'discrete'), then one gain per ear. Levels above 100 % go through a guard limiter (no clipping).
    this.balIn = ctx.createGain();
    this.balIn.channelCount = 2;
    this.balIn.channelCountMode = 'explicit';
    this.balIn.channelInterpretation = 'speakers';
    const bSplit = ctx.createChannelSplitter(2);
    const bMerge = ctx.createChannelMerger(2);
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
    bMerge.connect(this.guard).connect(guardClip).connect(this.guardWet).connect(this.output);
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
    set(this.post.gain, dbToGain(l.on ? l.postGain : 0));
    this.ears = { left: s.balance.left / 100, right: s.balance.right / 100 };
    this.applyEars();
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
      ctx: this.ctx.state,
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
      this.clip.connect(this.balIn);
    } else {
      this.input.connect(this.balIn); // master off: only the balance (a pass-through at 100 % / 100 %)
    }
  }

  private buildBands(count: number): void {
    const freqs = BAND_FREQS[count as 5 | 10 | 12];
    try {
      this.head.disconnect();
    } catch {}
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
    let node: AudioNode = this.head;
    for (const f of this.filters) node = node.connect(f);
    node.connect(this.bandsOut);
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
