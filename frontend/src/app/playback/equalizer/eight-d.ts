// 8D: the song circles slowly around the listener's head (like the "8D audio" uploads), as one stage of the
// equalizer chain (eq-graph.ts). Built 2026-12-31 (user: "set 8D in the equalizer and every song plays in 8D").
//
// What 8D producers do: the finished mix goes through a binaural / 3D panner whose position is automated in a
// circle around the head (one turn every ~4–15 s), plus reverb so it sounds like a room, best on headphones.
// The cues that make a sound feel "over there" (and that this stage recreates, cheaply):
//   - level difference between the ears, bigger for highs than for lows (the head shadows the far ear's highs)
//   - time difference: the far ear hears it up to ~0.65 ms later
//   - behind the head the highs get duller (the outer ear shades them), so "behind" sounds darker than "in front"
//   - a steady room (reverb) around the moving source
//
//   input (stereo) → mono ─┬─ direct ──────┬─ gain aL(t) ─┐
//                          │               └─ gain aR(t) ─┼→ (L) delay dL(t) ─┐
//                          ├─ lowpass 1.5k ┬─ gain bL(t) ─┘                   ├→ merger → dry level → makeup → output
//                          │               └─ gain bR(t) ──→ (R) delay dR(t) ─┘                          ↑
//                          └─ room send → lowpass → 4 feedback combs (2 per ear) → room level ───────────┘
//
// The six moving values (a / b = level of the highs / the lows per ear, d = delay per ear) are AudioParam automation
// curves (setValueCurveAtTime) computed here for the next 15 minutes and handed to the audio thread in one go, so the
// sound keeps turning with the screen off even if the app's timers are throttled (a refresh tops the curves up every
// minute and when the app comes back; if they ever ran out the sound would just stay where it is). A change (speed,
// depth, shape) recomputes them from 30 ms ahead, continuing from exactly where the sound is and gliding into the
// new values (the position is integrated here, so nothing jumps). Room changes are plain smoothed parameters.
//
// Cost (test/eight-d.mjs, Claude.md "8D"): measured in headless Chrome, an automation curve on a gain is ~5× cheaper
// than an OscillatorNode driving it (the first version used 6 oscillators: as costly as an HRTF panner), and a
// moving PannerNode('HRTF') (convolution with measured head responses, crossfading two of them while it moves) costs
// several times this whole stage. A ConvolverNode room cost more than the 4 combs; the combs (feedback loops) and
// the room's filter are disconnected while the room is 0. The app had crackling on starved
// phones, so the cheapest stage that still sounds like 8D won.
import { E8Settings, E8Shape, e8Pos } from './eq-model';

const ITD = 0.00065; // s, the far ear's largest delay
const BASE_DELAY = 0.0002; // s, both ears
const RAMP = 0.08; // s, time constant of depth / speed / room changes
const SHAPE_BLEND = 0.12; // s, time constant of a shape change
const LOOKAHEAD = 0.03; // s: new curves start this far ahead (the audio thread renders a little ahead)
const RATE = 40; // curve points per second (linear in between)
const QUICK_S = 60; // first curve after a change (cheap to compute while a slider moves)
const HORIZON_S = 900; // then: 15 minutes
const REFRESH_MS = 60_000;
const SHADOW_HZ = 1500;
/** Level match: the mono sum of a typical (mostly centred) stereo mix + the per-ear curves (which keep the power of
 *  the lows constant at 1 over both ears) are ~3 dB quieter than the original stereo: made up here. */
const MAKEUP = 1.62; // measured (test/eight-d.mjs): 8D on vs off within ±0.3 dB for room 0 … 100
const COMBS = [0.0297, 0.0371, 0.0411, 0.0437]; // s (even = left ear, odd = right ear)
const DAMP_HZ = 3500;
const ROOM_SEND = 0.35; // measured: the combs' level for music (mostly lows) is well above the white-noise estimate

type Control = 'aL' | 'aR' | 'bL' | 'bR' | 'dL' | 'dR';
const CONTROLS: Control[] = ['aL', 'aR', 'bL', 'bR', 'dL', 'dR'];
/** each control with depth 0 (the sound in the middle: equal level in both ears, no delay difference) */
const STATIC: Record<Control, number> = { aL: Math.SQRT1_2, aR: Math.SQRT1_2, bL: 0, bR: 0, dL: BASE_DELAY, dR: BASE_DELAY };

/** The six controls at turn angle θ, at full depth. */
export function e8Controls(shape: E8Shape, th: number): Record<Control, number> {
  const { x, y } = e8Pos(shape, th);
  const ear = (side: number) => {
    const near = Math.sin(((1 + side) / 2) * (Math.PI / 2)); // 0 far … 0.707 centre … 1 near (equal-power law)
    const back = Math.max(0, -y);
    const hi = (0.08 + 0.92 * near) * (1 - 0.5 * back); // far ear: highs −22 dB; behind: highs up to −6 dB
    const lo = 0.3 + 0.7 * near; // far ear: lows −10 dB (8D uploads swing almost fully into one ear)
    return { hi, lo, delay: BASE_DELAY + ITD * Math.max(0, -side) };
  };
  const L = ear(-x);
  const R = ear(x);
  const n = 1 / Math.sqrt(L.lo * L.lo + R.lo * R.lo); // lows: constant power over both ears
  return { aL: L.hi * n, aR: R.hi * n, bL: (L.lo - L.hi) * n, bR: (R.lo - R.hi) * n, dL: L.delay, dR: R.delay };
}

/** One turn of each control as a table (linear interpolation in between). */
const TABLE = 1024;
const tables = new Map<E8Shape, Record<Control, Float32Array>>();
function tableOf(shape: E8Shape): Record<Control, Float32Array> {
  let t = tables.get(shape);
  if (t) return t;
  t = Object.fromEntries(CONTROLS.map((c) => [c, new Float32Array(TABLE + 1)])) as Record<Control, Float32Array>;
  for (let i = 0; i <= TABLE; i++) {
    const v = e8Controls(shape, (i / TABLE) * 2 * Math.PI);
    for (const c of CONTROLS) t[c][i] = v[c];
  }
  tables.set(shape, t);
  return t;
}
const TWO_PI = 2 * Math.PI;
function lookup(tab: Float32Array, th: number): number {
  let p = (th / TWO_PI) % 1;
  if (p < 0) p += 1;
  const x = p * TABLE;
  const i = Math.floor(x);
  return tab[i] + (tab[i + 1] - tab[i]) * (x - i);
}

/** The movement from `t0` on: angle, speed, depth and shape each glide from their old to their new value. */
interface Segment {
  t0: number;
  th0: number;
  w0: number; // rad/s at t0
  w1: number; // rad/s target
  d0: number;
  d1: number;
  from: E8Shape;
  to: E8Shape;
  u0: number; // how far the shape blend already was at t0 (0 = `from`, 1 = `to`)
}
function stateAt(s: Segment, t: number) {
  const tau = Math.max(0, t - s.t0);
  const k = Math.exp(-tau / RAMP);
  return {
    th: s.th0 + s.w1 * tau + (s.w0 - s.w1) * RAMP * (1 - k),
    w: s.w1 + (s.w0 - s.w1) * k,
    d: s.d1 + (s.d0 - s.d1) * k,
    u: 1 - (1 - s.u0) * Math.exp(-tau / SHAPE_BLEND),
  };
}

export class EightD {
  readonly input: GainNode;
  readonly output: GainNode;
  private readonly ctx: BaseAudioContext;
  private readonly params = {} as Record<Control, AudioParam>;
  private readonly nodes: AudioNode[] = [];
  private readonly dryLevel: GainNode;
  private readonly roomSend: GainNode;
  private readonly roomLevel: GainNode;
  private readonly fbs: GainNode[] = [];
  private roomMerge!: ChannelMergerNode;
  private seg: Segment;
  private cfg: E8Settings;
  private until = 0; // curves are scheduled up to this time
  private room = -1;
  private roomOn = false;
  private roomTimer: any = null;
  private longTimer: any = null;
  private refresh: any = null;
  private stopped = false;
  private offline = false;
  private readonly onVisible = () => this.topUp();

  constructor(ctx: BaseAudioContext, s: E8Settings) {
    this.ctx = ctx;
    this.cfg = { ...s };
    const g = (v = 1) => {
      const n = ctx.createGain();
      n.gain.value = v;
      this.nodes.push(n);
      return n;
    };
    // mono: a 1-channel 'speakers' node down-mixes (L + R) / 2
    this.input = g();
    this.input.channelCount = 1;
    this.input.channelCountMode = 'explicit';
    this.input.channelInterpretation = 'speakers';
    this.output = g(MAKEUP);
    const shadow = ctx.createBiquadFilter();
    shadow.type = 'lowpass';
    shadow.frequency.value = SHADOW_HZ;
    shadow.Q.value = -3; // dB (Web Audio's lowpass Q): no resonance
    this.nodes.push(shadow);
    this.input.connect(shadow);
    const merge = ctx.createChannelMerger(2);
    this.nodes.push(merge);
    this.dryLevel = g();
    merge.connect(this.dryLevel).connect(this.output);

    const ears = { L: ctx.createDelay(0.01), R: ctx.createDelay(0.01) };
    this.nodes.push(ears.L, ears.R);
    ears.L.connect(merge, 0, 0);
    ears.R.connect(merge, 0, 1);
    const level = (c: Control, from: AudioNode, to: AudioNode) => {
      const n = g(STATIC[c]);
      from.connect(n).connect(to);
      this.params[c] = n.gain;
    };
    level('aL', this.input, ears.L);
    level('aR', this.input, ears.R);
    level('bL', shadow, ears.L);
    level('bR', shadow, ears.R);
    ears.L.delayTime.value = ears.R.delayTime.value = BASE_DELAY;
    this.params.dL = ears.L.delayTime;
    this.params.dR = ears.R.delayTime;

    // room: 4 damped feedback combs (2 per ear, different lengths = a wide, smooth tail), fed from the mono sum
    this.roomSend = g(0);
    this.roomLevel = g(0);
    const roomMerge = ctx.createChannelMerger(2);
    this.nodes.push(roomMerge);
    // (input → roomSend and the combs → roomLevel: connected only while the room is above 0, see setRoom(): feedback
    // loops are computed whenever their output is pulled, even with silence going in)
    // one damping filter before the combs (in each loop it would cost 4 filters: measured ~2× the combs' work)
    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = DAMP_HZ;
    damp.Q.value = -3; // dB: no resonance
    this.nodes.push(damp);
    this.roomSend.connect(damp);
    COMBS.forEach((len, i) => {
      const d = ctx.createDelay(0.1);
      d.delayTime.value = len;
      const fb = g(0);
      this.nodes.push(d);
      damp.connect(d);
      d.connect(fb).connect(d);
      d.connect(roomMerge, 0, i % 2);
      this.fbs.push(fb);
    });
    this.roomMerge = roomMerge;
    this.roomLevel.connect(this.output);

    // starts in the middle and glides out to the circle (depth 0 → the set depth)
    const t0 = ctx.currentTime + LOOKAHEAD;
    this.seg = { t0, th0: 0, w0: TWO_PI / s.speed, w1: TWO_PI / s.speed, d0: 0, d1: s.depth / 100, from: s.shape, to: s.shape, u0: 1 };
    this.setRoom(s.room);
    if (typeof OfflineAudioContext !== 'undefined' && ctx instanceof OfflineAudioContext) {
      // tests / measurements: the whole render at once, no timers (they would fire while it renders)
      this.offline = true;
      this.schedule(ctx.length / ctx.sampleRate + 1);
      return;
    }
    this.schedule(QUICK_S);
    this.refresh = setInterval(() => this.topUp(), REFRESH_MS);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onVisible);
  }

  /** Apply speed / depth / room / shape smoothly. */
  set(s: E8Settings): void {
    if (this.stopped) return;
    const c = this.cfg;
    if (s.speed !== c.speed || s.depth !== c.depth || s.shape !== c.shape) {
      const t0 = this.ctx.currentTime + LOOKAHEAD;
      const now = stateAt(this.seg, t0);
      const shapeNow = now.u >= 0.5 ? this.seg.to : this.seg.from;
      const blending = s.shape !== shapeNow;
      this.seg = {
        t0,
        th0: now.th,
        w0: now.w,
        w1: TWO_PI / s.speed,
        d0: now.d,
        d1: s.depth / 100,
        from: blending ? shapeNow : s.shape,
        to: s.shape,
        u0: blending ? 0 : 1,
      };
      this.cfg = { ...s };
      this.schedule(QUICK_S);
    }
    if (s.room !== this.room) this.setRoom(s.room);
    this.cfg = { ...s };
  }

  /** Where the turn is now (0 … 1), for the sheet's orbit picture. */
  phase(): number {
    const p = stateAt(this.seg, this.ctx.currentTime).th / TWO_PI;
    return p - Math.floor(p);
  }

  /** Stop the curves and disconnect everything (after the stage has faded out). */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.roomTimer);
    clearTimeout(this.longTimer);
    clearInterval(this.refresh);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisible);
    for (const c of CONTROLS) this.params[c].cancelScheduledValues(0);
    for (const n of this.nodes) n.disconnect();
  }

  /** Curves running low (less than half the horizon left): schedule more, continuing the same movement. */
  private topUp(): void {
    if (!this.stopped && this.until - this.ctx.currentTime < HORIZON_S / 2) this.schedule(HORIZON_S, true);
  }

  /** (Re)schedule every control from `seg` (or from now on, continuing it) for `secs` seconds. */
  private schedule(secs: number, continuing = false): void {
    const ctx = this.ctx;
    let t0 = ctx.currentTime + LOOKAHEAD;
    if (continuing) {
      // carry on from where the movement is: the glides are long over, start a fresh segment there
      const st = stateAt(this.seg, t0);
      this.seg = { t0, th0: st.th, w0: st.w, w1: this.seg.w1, d0: st.d, d1: this.seg.d1, from: this.seg.to, to: this.seg.to, u0: 1 };
    } else t0 = this.seg.t0;
    if (this.offline) secs = Math.max(secs, (ctx as OfflineAudioContext).length / ctx.sampleRate - t0 + 1);
    const n = Math.max(2, Math.round(secs * RATE));
    const dt = secs / (n - 1);
    const seg = this.seg;
    const A = tableOf(seg.from);
    const B = tableOf(seg.to);
    const curves = Object.fromEntries(CONTROLS.map((c) => [c, new Float32Array(n)])) as Record<Control, Float32Array>;
    for (let i = 0; i < n; i++) {
      const st = stateAt(seg, t0 + i * dt);
      for (const c of CONTROLS) {
        const full = seg.from === seg.to ? lookup(B[c], st.th) : (1 - st.u) * lookup(A[c], st.th) + st.u * lookup(B[c], st.th);
        curves[c][i] = STATIC[c] + st.d * (full - STATIC[c]);
      }
    }
    for (const c of CONTROLS) {
      const p = this.params[c];
      // hold the value the old curve has at t0 (= the new curve's first point), then the new curve
      if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(t0);
      else p.cancelScheduledValues(t0);
      try {
        p.setValueCurveAtTime(curves[c], t0, secs);
      } catch {
        try {
          p.setValueCurveAtTime(curves[c], t0 + 0.001, secs);
        } catch {}
      }
    }
    this.until = t0 + secs;
    // after a change: the long curve once the listener has stopped moving the slider
    clearTimeout(this.longTimer);
    if (secs < HORIZON_S && !this.offline) this.longTimer = setTimeout(() => !this.stopped && this.schedule(HORIZON_S, true), 1000);
  }

  private setRoom(room: number): void {
    const t = this.ctx.currentTime;
    this.room = room;
    const r = room / 100;
    // reverb time 0.7 … 2.3 s; feedback per comb for a 60 dB decay over that time
    const rt = 0.7 + 1.6 * r;
    let power = 0;
    COMBS.forEach((len, i) => {
      const fb = Math.pow(10, (-3 * len) / rt);
      this.fbs[i].gain.setTargetAtTime(fb, t, RAMP);
      power += 1 / (1 - fb * fb);
    });
    // room level ≈ wet × the source's, dry lowered to match (total level stays)
    const wet = 0.6 * r;
    this.roomSend.gain.setTargetAtTime(r > 0 ? ROOM_SEND * Math.sqrt(2 / power) : 0, t, RAMP);
    this.roomLevel.gain.setTargetAtTime(wet, t, RAMP);
    this.dryLevel.gain.setTargetAtTime(1 / Math.sqrt(1 + wet * wet), t, RAMP);
    // the combs cost nothing while the room is 0 (disconnected once their tail has died away)
    clearTimeout(this.roomTimer);
    if (r > 0 && !this.roomOn) {
      this.roomOn = true;
      this.input.connect(this.roomSend);
      this.roomMerge.connect(this.roomLevel);
    } else if (r === 0 && this.roomOn) {
      this.roomTimer = setTimeout(() => {
        if (this.room !== 0 || !this.roomOn || this.stopped) return;
        this.roomOn = false;
        try {
          this.input.disconnect(this.roomSend);
          this.roomMerge.disconnect(this.roomLevel);
        } catch {}
      }, 3000); // the tail has died away (reverb time ≤ 2.3 s)
    }
  }
}
