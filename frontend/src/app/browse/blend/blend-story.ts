// The Bone Blend "story": a 1080×1920 picture (phone story size) with the members, the taste match and the songs
// that connect them. Drawn on a canvas (no libraries); covers from other hosts are drawn only when they allow it
// (CORS), else a bone-white record stands in, so the canvas never gets tainted and can always be exported.
import { BlendData, BlendMember, drawCover, initialOf, memberColor } from './blend.service';

const W = 1080;
const H = 1920;
const BONE = '#f5ecdc';
const FONT = 'Inter, system-ui, sans-serif';

const load = (src: string, cors: boolean) =>
  new Promise<HTMLImageElement | null>((done) => {
    if (!src) return done(null);
    const img = new Image();
    if (cors) img.crossOrigin = 'anonymous';
    img.onload = () => done(img);
    img.onerror = () => done(null);
    img.src = src;
  });

const fit = (g: CanvasRenderingContext2D, text: string, max: number) => {
  if (g.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && g.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
};

function avatar(g: CanvasRenderingContext2D, m: BlendMember, img: HTMLImageElement | null, x: number, y: number, r: number) {
  g.save();
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.clip();
  if (img) {
    const s = Math.max((2 * r) / img.width, (2 * r) / img.height);
    g.drawImage(img, x - (img.width * s) / 2, y - (img.height * s) / 2, img.width * s, img.height * s);
  } else {
    g.fillStyle = memberColor(m);
    g.fillRect(x - r, y - r, 2 * r, 2 * r);
    g.fillStyle = BONE;
    g.font = `700 ${Math.round(r)}px ${FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(initialOf(m), x, y + r * 0.05);
  }
  g.restore();
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.strokeStyle = BONE;
  g.lineWidth = 6;
  g.stroke();
}

/** Draws the story; resolves the canvas (call toBlob / toDataURL on it). */
export async function drawStory(b: BlendData, viewerId: number | null): Promise<HTMLCanvasElement> {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  try {
    await (document as any).fonts?.ready;
  } catch {}

  // night ground + soft glow
  const bg = g.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#2a1446');
  bg.addColorStop(0.55, '#170c2a');
  bg.addColorStop(1, '#0b0614');
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  const glow = g.createRadialGradient(W / 2, 520, 40, W / 2, 520, 620);
  glow.addColorStop(0, 'rgba(160, 110, 255, 0.45)');
  glow.addColorStop(1, 'rgba(160, 110, 255, 0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, W, H);
  // groove rings
  g.strokeStyle = 'rgba(245, 236, 220, 0.06)';
  g.lineWidth = 2;
  for (let r = 300; r < 900; r += 26) {
    g.beginPath();
    g.arc(W / 2, 520, r, 0, Math.PI * 2);
    g.stroke();
  }

  g.textAlign = 'center';
  g.fillStyle = BONE;
  g.font = `800 44px ${FONT}`;
  g.textBaseline = 'alphabetic';
  g.fillText('BONE BLEND', W / 2, 150);
  g.font = `700 64px ${FONT}`;
  g.fillText(fit(g, b.title, W - 160), W / 2, 240);

  // the cover (members' pictures) in the middle
  const coverImg = await load(await drawCover(b.members, 520), false);
  if (coverImg) g.drawImage(coverImg, W / 2 - 260, 290, 520, 520);

  // the score
  const me = b.members.find((m) => m.id === viewerId);
  const score = b.match.pair ?? b.match.group;
  g.font = `900 220px ${FONT}`;
  g.fillStyle = BONE;
  g.fillText(score === null ? '—' : `${score}%`, W / 2, 1040);
  g.font = `600 44px ${FONT}`;
  g.fillStyle = 'rgba(245, 236, 220, 0.8)';
  const label = score === null ? 'Invite friends to see your match'
    : b.members.length === 2 ? 'taste match' : `group taste match${me?.match != null ? ` · you ${me.match}%` : ''}`;
  g.fillText(label, W / 2, 1110);

  // members row
  const shown = b.members.slice(0, 6);
  const imgs = await Promise.all(shown.map((m) => load(m.avatar || '', /^https?:/.test(m.avatar || ''))));
  const r = 52;
  const gap = 20;
  const rowW = shown.length * 2 * r + (shown.length - 1) * gap;
  shown.forEach((m, i) => avatar(g, m, imgs[i], W / 2 - rowW / 2 + r + i * (2 * r + gap), 1210, r));
  if (b.members.length > shown.length) {
    g.font = `600 36px ${FONT}`;
    g.fillStyle = BONE;
    g.fillText(`+${b.members.length - shown.length}`, W / 2 + rowW / 2 + 60, 1222);
  }

  // songs that connect you
  const songs = (b.connecting.length ? b.connecting : b.tracks).slice(0, 4);
  g.textAlign = 'left';
  g.font = `700 40px ${FONT}`;
  g.fillStyle = BONE;
  g.fillText(b.connecting.length ? 'Songs that connect you' : 'In your Blend', 110, 1360);
  const covers = await Promise.all(songs.map((t) => load(t.thumbnails?.[t.thumbnails.length - 1] || '', true)));
  songs.forEach((t, i) => {
    const y = 1400 + i * 112;
    const img = covers[i];
    g.save();
    g.beginPath();
    g.roundRect(110, y, 88, 88, 12);
    g.clip();
    if (img) g.drawImage(img, 110, y, 88, 88);
    else {
      g.fillStyle = '#3a2160';
      g.fillRect(110, y, 88, 88);
      g.fillStyle = BONE;
      g.beginPath();
      g.arc(154, y + 44, 28, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#3a2160';
      g.beginPath();
      g.arc(154, y + 44, 7, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
    g.fillStyle = BONE;
    g.font = `700 38px ${FONT}`;
    g.fillText(fit(g, t.title, W - 360), 226, y + 38);
    g.fillStyle = 'rgba(245, 236, 220, 0.7)';
    g.font = `500 32px ${FONT}`;
    g.fillText(fit(g, (t.artists || []).map((a) => a.name).join(', '), W - 360), 226, y + 80);
  });

  g.textAlign = 'center';
  g.fillStyle = 'rgba(245, 236, 220, 0.85)';
  g.font = `600 36px ${FONT}`;
  g.fillText('Dig in together on Marrow', W / 2, H - 80);
  return c;
}

export const storyBlob = (c: HTMLCanvasElement) => new Promise<Blob | null>((done) => c.toBlob(done, 'image/png'));
