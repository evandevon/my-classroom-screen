// "Eyes on me": dims the whole screen, pauses anything playing (sounds, video clips, YouTube,
// a moving background), and plays a sound to get the class's attention. A tap anywhere, or Esc,
// carries on, and whatever was playing starts again. Timers keep counting.
//
// Widgets that play sound or video join in with onHush(fn): fn(true) when the screen dims,
// fn(false) when it comes back. They pause only what's playing and remember to restart it.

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
  tell(true);
  if (sound && sound !== 'none') play(sound);
  const close = () => { if (open !== dlg) return; open = null; dlg.close(); dlg.remove(); tell(false); };
  dlg.addEventListener('click', close);
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });   // Esc
}
