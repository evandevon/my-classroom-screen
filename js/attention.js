// "Eyes on me": dims the whole screen, pauses everything that's playing, and plays a sound to get
// the class's attention. A tap anywhere, or Esc, carries on, and whatever was playing starts again.
// Timers keep counting.
//
// What gets paused:
//  • every <audio> and <video> the page has played (Audio widget, Video loop, whiteboard voice
//    notes, background videos…) — found by keeping a note of each one when it starts playing;
//  • embedded players in every <iframe>: YouTube, Vimeo, Spotify and SoundCloud, through each
//    one's message protocol. Other websites can't be reached from here (browsers don't allow it);
//  • anything else a widget plays itself (the Audio widget's gap-free loops, the noise meter's
//    listening, a moving background) — widgets join in with onHush(fn).

import { h } from './util.js';
import { play } from './sound.js';

const listeners = new Set();
let open = null;

/** fn(hushed) is called when the attention screen opens (true) and closes (false). Returns an unsubscribe function. */
export function onHush(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const tell = (on) => { for (const fn of listeners) { try { fn(on); } catch (e) { console.error(e); } } };

export const isHushed = () => !!open;

// ---------- <audio> and <video> ----------
// Each element that starts playing is noted (weakly, so it can still be thrown away).
const media = new Set();
const realPlay = HTMLMediaElement.prototype.play;
HTMLMediaElement.prototype.play = function play(...args) {
  media.add(new WeakRef(this));
  return realPlay.apply(this, args);
};
document.addEventListener('play', (e) => { if (e.target instanceof HTMLMediaElement) media.add(new WeakRef(e.target)); }, true);   // autoplay, and the element's own controls

function pauseMedia() {
  const paused = [];
  for (const ref of [...media]) {
    const el = ref.deref();
    if (!el) { media.delete(ref); continue; }
    if (el.paused || el.srcObject) continue;   // a live camera picture isn't "playing" anything
    el.pause();
    paused.push(el);
  }
  return () => paused.forEach((el) => { if (el.paused) el.play().catch(() => {}); });
}

// ---------- embedded players ----------
const PLAYERS = [
  {
    name: 'youtube', test: /^https:\/\/(www\.)?youtube(-nocookie)?\.com\/embed\//,
    hello: (w, o) => w.postMessage(JSON.stringify({ event: 'listening', id: 'hush', channel: 'widget' }), o),
    read(d) {
      const st = d?.event === 'onStateChange' ? d.info : d?.event === 'infoDelivery' ? d.info?.playerState : undefined;
      return typeof st === 'number' ? st === 1 || st === 3 : undefined;   // 1 playing, 3 buffering
    },
    pause: (w, o) => w.postMessage(JSON.stringify({ event: 'command', func: 'pauseVideo', args: [] }), o),
    play: (w, o) => w.postMessage(JSON.stringify({ event: 'command', func: 'playVideo', args: [] }), o),
  },
  {
    name: 'vimeo', test: /^https:\/\/player\.vimeo\.com\//,
    hello: (w, o) => ['play', 'pause', 'ended'].forEach((value) => w.postMessage({ method: 'addEventListener', value }, o)),
    read: (d) => (d?.event === 'play' || d?.event === 'playing' ? true : d?.event === 'pause' || d?.event === 'ended' ? false : undefined),
    pause: (w, o) => w.postMessage({ method: 'pause' }, o),
    play: (w, o) => w.postMessage({ method: 'play' }, o),
  },
  {
    name: 'spotify', test: /^https:\/\/open\.spotify\.com\/embed/,
    hello: () => {},
    read: (d) => (d?.type === 'playback_update' && typeof d.payload?.isPaused === 'boolean' ? !d.payload.isPaused : undefined),
    pause: (w, o) => w.postMessage({ command: 'pause' }, o),
    play: (w, o) => w.postMessage({ command: 'resume' }, o),
  },
  {
    name: 'soundcloud', test: /^https:\/\/w\.soundcloud\.com\/player/,
    hello: (w, o) => ['play', 'pause', 'finish'].forEach((value) => w.postMessage(JSON.stringify({ method: 'addEventListener', value }), o)),
    read: (d) => (d?.method === 'play' ? true : d?.method === 'pause' || d?.method === 'finish' ? false : undefined),
    pause: (w, o) => w.postMessage(JSON.stringify({ method: 'pause' }), o),
    play: (w, o) => w.postMessage(JSON.stringify({ method: 'play' }), o),
  },
];
const playerOf = (f) => { const src = f.src || ''; return PLAYERS.find((p) => p.test.test(src)); };
const originOf = (f) => { try { return new URL(f.src).origin; } catch { return '*'; } };

// Whether each player is playing, as it last told us. A player only starts telling us after it
// has been asked, and it may not be ready for a while after loading, so we keep asking.
const playing = new WeakMap();   // window → true / false
const answered = new WeakSet();
addEventListener('message', (e) => {
  const f = [...document.querySelectorAll('iframe')].find((x) => x.contentWindow === e.source);
  const p = f && playerOf(f);
  if (!p) return;
  let d = e.data;
  if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return; } }
  answered.add(e.source);
  const now = p.read(d);
  if (now !== undefined) playing.set(e.source, now);
});
setInterval(() => {
  for (const f of document.querySelectorAll('iframe')) {
    const p = playerOf(f);
    const w = f.contentWindow;
    if (p && w && !answered.has(w)) { try { p.hello(w, originOf(f)); } catch { /* not loaded yet */ } }
  }
}, 1000);

function pauseFrames() {
  const toResume = [];
  for (const f of document.querySelectorAll('iframe')) {
    if (f.closest('[data-own-hush]')) continue;   // handles itself (the YouTube background)
    const p = playerOf(f);
    const w = f.contentWindow;
    if (!p || !w) continue;
    const o = originOf(f);
    // Paused whatever we think; started again only if we know it was playing.
    try { p.pause(w, o); } catch { /* ignore */ }
    if (playing.get(w)) toResume.push(() => { try { p.play(w, o); } catch { /* ignore */ } });
  }
  return () => toResume.forEach((fn) => fn());
}

// ---------- the dimmed screen ----------
/** Dim the screen with a message. sound: a name from SOUNDS, or 'none'. */
export function showAttention({ message = 'Eyes on me', icon = '👀', sound = 'xylophone' } = {}) {
  if (open) return;
  const dlg = h('dialog', { class: 'attention', 'aria-label': message || 'Eyes on me' },
    h('div', { class: 'att-icon', 'aria-hidden': 'true' }, icon),
    h('div', { class: 'att-msg' }, message || 'Eyes on me'),
    h('button', { class: 'att-go', autofocus: true }, 'Carry on'),
    h('div', { class: 'att-hint' }, 'Tap anywhere to carry on'));
  open = dlg;
  document.body.append(dlg);
  dlg.showModal();
  tell(true);   // widgets first, so the Audio widget remembers its own sound
  const resumeMedia = pauseMedia();
  const resumeFrames = pauseFrames();
  if (sound && sound !== 'none') play(sound);
  const close = () => {
    if (open !== dlg) return;
    open = null;
    dlg.close();
    dlg.remove();
    resumeMedia();
    resumeFrames();
    tell(false);
  };
  dlg.addEventListener('click', close);
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });   // Esc
}
