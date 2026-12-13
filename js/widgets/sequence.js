import { h, uid, pickFile, toast } from '../util.js';
import { db, assetURL } from '../storage.js';
import { play, scheduleSound, soundSelect } from '../sound.js';
import { onTick } from '../ticker.js';
import { ICONS, COLOURS } from './schoolday.js';
import { panel, field, numberInput, textInput, checkbox, select } from './_common.js';

// Sequence timer (Pomodoro style): a list of timers, each with its own length, words, colour and
// emoji or picture, that run one after another by themselves — and can repeat.
// Like the interval timer, the whole run is worked out from one start time, and the sounds are booked
// on the audio clock, so it stays on time with the tab in the background.
//
// Pictures are kept as files in this browser: each step's picture id is also listed in picAssetIds,
// so backups, project files and "clean up unused files" know about them.

const BOOK_AHEAD_MS = 90_000;
const MAX_STEPS = 30;

const st = (icon, label, min, colour, sound = 'chime') => ({ id: uid('sq'), icon, label, sec: Math.round(min * 60), colour, img: null, sound });

const PRESETS = {
  pomodoro: {
    label: '🍅 Pomodoro (25 / 5, long break)',
    repeat: 1,
    make: () => [
      st('🧠', 'Focus', 25, '#e5484d'), st('☕', 'Short break', 5, '#2a9d8f', 'ding'),
      st('🧠', 'Focus', 25, '#e5484d'), st('☕', 'Short break', 5, '#2a9d8f', 'ding'),
      st('🧠', 'Focus', 25, '#e5484d'), st('☕', 'Short break', 5, '#2a9d8f', 'ding'),
      st('🧠', 'Focus', 25, '#e5484d'), st('🛋️', 'Long break', 15, '#3b6fd8', 'harp'),
    ],
  },
  kids: {
    label: '🧒 Junior Pomodoro (10 / 2 × 3)',
    repeat: 3,
    make: () => [st('✏️', 'Work time', 10, '#3b6fd8'), st('🤸', 'Move break', 2, '#f5a524', 'ding')],
  },
  lesson: {
    label: '🧑‍🏫 Lesson (warm up → pack up)',
    repeat: 1,
    make: () => [
      st('🗣️', 'Warm up', 5, '#8e5bd9'), st('🧑‍🏫', 'Learn', 10, '#3b6fd8'),
      st('✏️', 'Try it', 20, '#2a9d8f'), st('⭐', 'Share', 5, '#e9c600'), st('🧹', 'Pack up', 5, '#8a94a6', 'tidyup'),
    ],
  },
  stations: {
    label: '🔁 Stations (8 min + 1 to move × 4)',
    repeat: 4,
    make: () => [st('🔬', 'Station time', 8, '#2a9d8f'), st('🚶', 'Move to the next station', 1, '#f5a524', 'whistle')],
  },
  blank: { label: 'Start a new list', repeat: 1, make: () => [st('📌', 'First timer', 5, '#3b6fd8')] },
};

/** "25:00", "1:05:00", or "45" under a minute. */
const fmt = (sec) => {
  const t = Math.max(0, Math.ceil(sec));
  const hh = Math.floor(t / 3600), mm = Math.floor((t % 3600) / 60), ss = t % 60;
  const p = (n) => String(n).padStart(2, '0');
  return hh ? `${hh}:${p(mm)}:${p(ss)}` : t >= 60 ? `${mm}:${p(ss)}` : String(t);
};
/** "25 min", "1 min 30 s", "45 s" — for the settings list and "Next" line. */
const lengthWords = (sec) => {
  const m = Math.floor(sec / 60), s = sec % 60;
  return m && s ? `${m} min ${s} s` : m ? `${m} min` : `${s} s`;
};

/** Black or white writing, whichever is easier to read on this colour. */
function inkFor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#1d1d1f';
  const n = parseInt(m[1], 16);
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return (L + 0.05) / 0.05 > 1.05 / (L + 0.05) ? '#1d1d1f' : '#fff';
}

/** The run, worked out from the list: where each step starts in a cycle, and how long it all is. */
function plan(s) {
  const durs = s.steps.map((x) => Math.max(1, x.sec | 0) * 1000);
  const offs = [];
  let t = 0;
  for (const d of durs) { offs.push(t); t += d; }
  const cycle = t;
  const times = s.repeat > 0 ? s.repeat : Infinity;
  return { durs, offs, cycle, times, total: cycle * times };
}
/** Which step is running at `now` ms into the run (null when it has finished). */
function where(p, now) {
  if (!p.cycle || now >= p.total) return null;
  const c = Math.floor(now / p.cycle);
  const t = now - c * p.cycle;
  let i = p.offs.length - 1;
  while (i > 0 && p.offs[i] > t) i--;
  const start = c * p.cycle + p.offs[i];
  return { i, c, start, end: start + p.durs[i] };
}

export default {
  type: 'sequence',
  title: 'Sequence timer',
  icon: '🍅',
  group: 'core',
  size: [560, 420],
  /** Saved to My widgets: keep the list, start the run fresh. */
  fresh(s) { Object.assign(s, { running: false, startAt: 0, elapsed: 0, held: false }); },
  hasSettings: true,
  /** Step pictures are deeper in the state: point them at the files' ids on this computer. */
  remapAssets(state, map) {
    for (const x of state.steps || []) if (x.img) x.img = map(x.img) || null;
  },
  defaultState: () => ({
    steps: PRESETS.pomodoro.make(),
    repeat: 1, // times through the list; 0 = keep going until stopped
    countdown: true,
    endSound: 'fanfare',
    showStrip: true,
    showNext: true,
    picAssetIds: [],
    running: false, startAt: 0, elapsed: 0,
  }),
  hold(s) {
    if (!s.running) return null;
    s.elapsed = Date.now() - s.startAt;
    s.running = false;
    s.held = true;
    return `Sequence timer: paused at ${fmt(s.elapsed / 1000)}`;
  },
  unhold(s) {
    if (!s.held) return;
    s.held = false;
    s.running = true;
    s.startAt = Date.now() - s.elapsed;
  },

  mount(ctx) {
    const s = ctx.state;
    if (!Array.isArray(s.steps) || !s.steps.length) s.steps = PRESETS.blank.make();

    const pic = h('div', { class: 'sq-pic', 'aria-hidden': 'true' });
    const labelEl = h('div', { class: 'sq-label' });
    const timeEl = h('div', { class: 'sq-time' });
    const subEl = h('div', { class: 'sq-sub' });
    const bar = h('div', { class: 'sq-bar' }, h('i'));
    const nextEl = h('div', { class: 'sq-next' });
    const strip = h('div', { class: 'sq-strip' });
    const playBtn = h('button', { class: 'btn primary big sq-play', onclick: () => (s.running ? pause() : start()) });
    const box = h('div', { class: 'sq' },
      h('div', { class: 'sq-main' }, pic, h('div', { class: 'sq-words' }, labelEl, timeEl, subEl)),
      bar,
      nextEl,
      strip,
      h('div', { class: 'sq-controls' },
        h('button', { class: 'btn big', title: 'Back to the start of this timer (tap again for the one before)', 'aria-label': 'Back', onclick: back }, '⏮'),
        h('button', { class: 'btn big', title: 'Start the whole list again', 'aria-label': 'Start again', onclick: reset }, '↺'),
        playBtn,
        h('button', { class: 'btn big', title: 'Skip to the next timer', 'aria-label': 'Skip to the next timer', onclick: skip }, '⏭'),
      ),
    );
    ctx.view.append(box);

    let bookings = [];
    let bookedTo = 0;
    let lastKey = '';
    let lastStrip = '';
    let picKey = '';
    let raf = 0;

    const elapsed = () => (s.running ? Date.now() - s.startAt : s.elapsed);
    function unbook() { bookings.forEach((b) => b.cancel()); bookings = []; bookedTo = 0; }
    /** Book the sounds for the next minute and a half (topped up while it runs). */
    function book() {
      if (!s.running) return;
      const p = plan(s);
      if (!p.cycle) return;
      const now = elapsed();
      const until = now + BOOK_AHEAD_MS;
      const from = Math.max(now + 50, bookedTo);
      const at = (ms) => s.startAt + ms;
      for (let c = Math.floor(from / p.cycle); c < p.times && c * p.cycle <= until; c++) {
        for (let i = 0; i < p.durs.length; i++) {
          const start = c * p.cycle + p.offs[i];
          const end = start + p.durs[i];
          if (start > until) break;
          if (start > from && s.steps[i].sound) bookings.push(scheduleSound(s.steps[i].sound, at(start)));
          if (s.countdown && p.durs[i] > 4000) for (const k of [3, 2, 1]) {
            const t = end - k * 1000;
            if (t > from && t <= until) bookings.push(scheduleSound('tick3', at(t)));
          }
        }
      }
      if (Number.isFinite(p.total) && p.total > from && p.total <= until && s.endSound) bookings.push(scheduleSound(s.endSound, at(p.total)));
      bookedTo = Math.max(bookedTo, until);
    }

    /** Move the run to `to` ms (keeps running if it was). */
    function jump(to, withSound = true) {
      const p = plan(s);
      to = Math.max(0, Math.min(to, p.total));
      if (s.running) {
        s.startAt = Date.now() - to;
        unbook(); book();
        const w = where(p, to);
        if (withSound && w && w.start === to && s.steps[w.i].sound) play(s.steps[w.i].sound);
      } else s.elapsed = to;
      ctx.save();
      draw();
    }
    function start() {
      const p = plan(s);
      if (!p.cycle) return;
      if (s.elapsed >= p.total) s.elapsed = 0;
      s.startAt = Date.now() - s.elapsed;
      s.running = true;
      const w = where(p, s.elapsed);
      if (w && w.start === s.elapsed && s.steps[w.i].sound) play(s.steps[w.i].sound);
      ctx.save();
      unbook();
      book();
      loop();
    }
    function pause() {
      s.elapsed = elapsed();
      s.running = false;
      unbook();
      ctx.save();
      draw();
    }
    function reset() {
      s.running = false;
      s.elapsed = 0;
      unbook();
      ctx.save();
      draw();
    }
    function skip() {
      const p = plan(s);
      const w = where(p, elapsed());
      jump(w ? w.end : p.total);
    }
    function back() {
      const p = plan(s);
      const now = elapsed();
      const w = where(p, Math.min(now, p.total - 1));
      if (!w) return jump(0);
      // More than 3 seconds in: back to the start of this one. Otherwise to the one before.
      if (now - w.start > 3000 || w.start === 0) jump(w.start);
      else jump(where(p, w.start - 1).start);
    }
    /** Tap a step in the strip: go to it (in this time through the list). */
    function goTo(i) {
      const p = plan(s);
      const w = where(p, Math.min(elapsed(), p.total - 1));
      const c = w ? w.c : 0;
      jump(c * p.cycle + p.offs[i]);
    }

    async function showPic(x) {
      const key = x ? `${x.img || ''}|${x.icon || ''}` : 'done';
      if (key === picKey) return;
      picKey = key;
      const url = x?.img ? await assetURL(x.img) : null;
      if (picKey !== key) return;
      if (url) pic.replaceChildren(h('img', { src: url, alt: '' }));
      else pic.replaceChildren(h('span', {}, x ? x.icon || '⏱️' : '🎉'));
      pic.classList.toggle('has-img', !!url);
      pic.hidden = !url && x && !x.icon;
    }

    function drawStrip(p, w, now) {
      const key = s.steps.map((x) => `${x.id}${x.icon}${x.colour}${x.sec}${x.label}`).join('|') + s.showStrip;
      if (key !== lastStrip) {
        lastStrip = key;
        strip.hidden = !s.showStrip || s.steps.length < 2;
        strip.replaceChildren(...s.steps.map((x, i) => h('button', {
          class: 'sq-chip',
          style: { '--k': x.colour, flexGrow: String(Math.max(1, x.sec)) },
          title: `${x.label || 'Timer'} · ${lengthWords(x.sec)} — tap to go to it`,
          'aria-label': `Go to ${x.label || `timer ${i + 1}`}`,
          onclick: () => goTo(i),
        }, h('i'), h('span', {}, x.icon || String(i + 1)))));
      }
      const chips = strip.children;
      for (let i = 0; i < chips.length; i++) {
        const done = !w ? now > 0 : i < w.i;
        const cur = w && i === w.i;
        chips[i].classList.toggle('done', done);
        chips[i].classList.toggle('on', !!cur);
        chips[i].firstChild.style.width = cur ? `${((now - w.start) / p.durs[i]) * 100}%` : done ? '100%' : '0%';
      }
    }

    function draw() {
      const p = plan(s);
      const now = Math.min(elapsed(), p.total);
      const w = where(p, now);
      const finished = !w && p.cycle > 0;
      if (finished && s.running) { s.running = false; s.elapsed = p.total; unbook(); ctx.save(); }
      const x = w ? s.steps[w.i] : null;
      const colour = x?.colour || '#8e5bd9';
      box.style.setProperty('--c', colour);
      box.style.setProperty('--on-c', inkFor(colour));
      box.dataset.state = finished ? 'done' : s.running ? 'run' : now === 0 ? 'ready' : 'paused';
      showPic(x);

      if (finished) {
        labelEl.textContent = 'All done! 🎉';
        timeEl.textContent = '';
        subEl.textContent = p.times > 1 ? `${p.times} times through · ${fmt(p.total / 1000)}` : `${s.steps.length} timers · ${fmt(p.total / 1000)}`;
        bar.firstChild.style.width = '100%';
        nextEl.textContent = '';
      } else {
        labelEl.textContent = x.label || `Timer ${w.i + 1}`;
        timeEl.textContent = fmt((w.end - now) / 1000);
        const bits = [];
        if (s.steps.length > 1) bits.push(`${w.i + 1} of ${s.steps.length}`);
        if (p.times > 1 && Number.isFinite(p.times)) bits.push(`round ${w.c + 1} of ${p.times}`);
        else if (!Number.isFinite(p.times)) bits.push(`round ${w.c + 1} · repeats`);
        if (Number.isFinite(p.total) && (s.steps.length > 1 || p.times > 1)) bits.push(`${fmt((p.total - now) / 1000)} left in all`);
        subEl.textContent = bits.join(' · ');
        bar.firstChild.style.width = `${((now - w.start) / p.durs[w.i]) * 100}%`;
        const nw = where(p, w.end);
        const nx = nw && s.steps[nw.i];
        nextEl.hidden = !s.showNext;
        nextEl.replaceChildren(...(nx
          ? [h('span', { class: 'sq-next-k' }, 'Next'), h('span', { class: 'sq-dot', style: { background: nx.colour } }), `${nx.icon || ''} ${nx.label || `Timer ${nw.i + 1}`}`.trim(), h('span', { class: 'sq-next-len' }, ` · ${lengthWords(nx.sec)}`)]
          : [h('span', { class: 'sq-next-k' }, 'Then'), ' finished 🎉']));
      }
      drawStrip(p, w, now);
      playBtn.textContent = s.running ? '❚❚' : '▶';
      playBtn.setAttribute('aria-label', s.running ? 'Pause' : 'Start');
      const key = finished ? 'done' : `${w.c}:${w.i}`;
      if (key !== lastKey) {
        const moved = lastKey !== '';
        lastKey = key;
        box.classList.remove('flash');
        if (moved && s.running) { void box.offsetWidth; box.classList.add('flash'); }
      }
    }
    function loop() {
      cancelAnimationFrame(raf);
      const step = () => { draw(); if (s.running) raf = requestAnimationFrame(step); };
      step();
    }
    // Keep booking sounds ahead, and keep the display right even in a background tab.
    const offTick = onTick(() => { if (s.running) { book(); if (document.hidden) draw(); } });

    if (s.running) { book(); loop(); } else draw();

    // ---------- settings ----------
    const syncPics = () => { s.picAssetIds = s.steps.map((x) => x.img).filter(Boolean); };
    let openPicker = null; // { id, kind } of the picker left open between redraws

    function drawSettings() {
      const changed = () => { syncPics(); ctx.save(); if (s.running) { unbook(); book(); } lastStrip = ''; draw(); };
      const redraw = () => { changed(); ctx.openSettings(); };
      const p = plan(s);

      const presets = h('div', { class: 'chips' }, ...Object.entries(PRESETS).map(([k, pr]) => h('button', {
        class: 'chip',
        onclick: () => {
          if (s.steps.length > 1 && !confirm(`Replace your ${s.steps.length} timers with “${pr.label.replace(/^\S+\s/, '')}”?`)) return;
          s.steps = pr.make();
          s.repeat = pr.repeat;
          reset();
          redraw();
        },
      }, pr.label)));

      const cards = s.steps.map((x, i) => {
        const iconBtn = h('button', { class: 'sday-iconbtn', title: 'Choose an emoji', 'aria-label': 'Choose an emoji' }, x.icon || '＋');
        const picker = h('div', { class: 'sday-picker', hidden: true });
        const showIcons = () => {
          openPicker = { id: x.id, kind: 'icon' };
          const own = h('input', { type: 'text', placeholder: 'or type/paste any emoji', class: 'sday-own', maxlength: 8 });
          own.addEventListener('input', () => { const v = own.value.trim(); if (v) { x.icon = v; iconBtn.textContent = v; changed(); } });
          picker.replaceChildren(
            h('div', { class: 'sday-icons' },
              h('button', { class: `sday-icon${!x.icon ? ' on' : ''}`, title: 'No emoji', onclick: (e) => { e.preventDefault(); x.icon = ''; openPicker = null; redraw(); } }, '∅'),
              ...ICONS.map((ic) => h('button', { class: `sday-icon${ic === x.icon ? ' on' : ''}`, onclick: (e) => { e.preventDefault(); x.icon = ic; openPicker = null; redraw(); } }, ic))),
            own,
          );
          picker.hidden = false;
        };
        iconBtn.addEventListener('click', (e) => {
          e.preventDefault();
          if (!picker.hidden && picker.dataset.kind === 'icon') { picker.hidden = true; openPicker = null; return; }
          picker.dataset.kind = 'icon';
          showIcons();
        });

        const colours = h('div', { class: 'sday-colours sq-colours' }, ...COLOURS.map((c) => h('button', {
          class: `swatch${c === x.colour ? ' on' : ''}`, style: { background: c }, 'aria-label': `Colour ${c}`,
          onclick: (e) => { e.preventDefault(); x.colour = c; redraw(); },
        })), h('input', { type: 'color', value: x.colour, title: 'Any colour', 'aria-label': 'Any colour', oninput: (e) => { x.colour = e.target.value; changed(); card.style.borderLeftColor = x.colour; } }));

        const setPicture = async (file) => {
          if (!file || !file.type.startsWith('image/')) return;
          const id = uid('asset');
          await db.putAsset({ id, blob: file, name: file.name, type: file.type, created: Date.now() });
          x.img = id;
          redraw();
        };
        const pasteBtn = navigator.clipboard?.read && h('button', { class: 'btn small', title: 'Paste a picture you copied', onclick: async () => {
          try {
            for (const item of await navigator.clipboard.read()) {
              const type = item.types.find((t) => t.startsWith('image/'));
              if (type) { const blob = await item.getType(type); return setPicture(new File([blob], `picture.${type.split('/')[1]}`, { type })); }
            }
            toast('There’s no picture on the clipboard. Copy one first (right-click a picture → Copy image).');
          } catch { toast('The browser didn’t allow reading the clipboard.'); }
        } }, '📋 Paste');
        const thumb = h('div', { class: 'sq-thumb' });
        if (x.img) assetURL(x.img).then((u) => { if (u) thumb.replaceChildren(h('img', { src: u, alt: '' })); else thumb.textContent = 'Picture not on this computer'; });
        const pictureRow = h('div', { class: 'sq-picrow' },
          x.img ? thumb : null,
          h('button', { class: 'btn small', onclick: async () => setPicture(await pickFile('image/*')) }, x.img ? 'Change picture' : '🖼 Add a picture'),
          pasteBtn,
          x.img && h('button', { class: 'btn small', onclick: () => { x.img = null; redraw(); } }, 'Remove picture'),
        );

        const mins = numberInput(Math.floor(x.sec / 60), (v) => { x.sec = Math.max(1, Math.max(0, v | 0) * 60 + (x.sec % 60)); changed(); }, { min: 0, max: 600, 'aria-label': 'Minutes' });
        const secs = numberInput(x.sec % 60, (v) => { x.sec = Math.max(1, Math.floor(x.sec / 60) * 60 + Math.max(0, Math.min(59, v | 0))); changed(); }, { min: 0, max: 59, 'aria-label': 'Seconds' });

        const move = (d) => { const j = i + d; if (j < 0 || j >= s.steps.length) return; [s.steps[i], s.steps[j]] = [s.steps[j], s.steps[i]]; redraw(); };
        const tools = h('div', { class: 'goto-card-tools' },
          h('button', { class: 'btn small', title: 'Move up', 'aria-label': 'Move up', disabled: i === 0, onclick: () => move(-1) }, '↑'),
          h('button', { class: 'btn small', title: 'Move down', 'aria-label': 'Move down', disabled: i === s.steps.length - 1, onclick: () => move(1) }, '↓'),
          s.steps.length < MAX_STEPS && h('button', { class: 'btn small', title: 'Make a copy of this timer', 'aria-label': 'Copy', onclick: () => { s.steps.splice(i + 1, 0, { ...x, id: uid('sq') }); redraw(); } }, '⧉'),
          s.steps.length > 1 && h('button', { class: 'btn small', title: 'Remove this timer', 'aria-label': 'Remove this timer', onclick: () => { s.steps.splice(i, 1); redraw(); } }, '✕'),
        );

        const card = h('div', { class: 'goto-card sq-card', style: { borderLeftColor: x.colour } },
          h('div', { class: 'goto-card-head' }, h('b', {}, `${i + 1}. ${x.label || 'Timer'}`), tools),
          h('div', { class: 'sq-cardrow' },
            iconBtn,
            textInput(x.label, (v) => { x.label = v; changed(); card.querySelector('.goto-card-head b').textContent = `${i + 1}. ${v || 'Timer'}`; }, { placeholder: 'Words, e.g. Focus', class: 'sq-labelin', 'aria-label': 'Words' }),
          ),
          picker,
          h('div', { class: 'sq-cardrow' },
            h('label', { class: 'sq-len' }, mins, h('span', {}, 'min')),
            h('label', { class: 'sq-len' }, secs, h('span', {}, 's')),
          ),
          field('Colour', colours),
          pictureRow,
          field('Sound when it starts', soundSelect(x.sound, (v) => { x.sound = v; changed(); })),
        );
        if (openPicker?.id === x.id && openPicker.kind === 'icon') { picker.dataset.kind = 'icon'; showIcons(); }
        return card;
      });

      const add = s.steps.length < MAX_STEPS && h('button', {
        class: 'btn',
        onclick: () => {
          const last = s.steps[s.steps.length - 1];
          const used = new Set(s.steps.map((x) => x.colour));
          s.steps.push(st('📌', '', last ? last.sec / 60 : 5, COLOURS.find((c) => !used.has(c)) || COLOURS[0]));
          redraw();
        },
      }, '+ Add a timer');

      const oneTime = fmt(p.cycle / 1000);
      panel(ctx, 'Sequence timer',
        h('p', { class: 'hint' }, 'Timers run one after another by themselves. Start from a ready-made list, or change the ones below.'),
        presets,
        h('h4', {}, `Your timers · ${oneTime} through the list`),
        ...cards,
        add,
        h('h4', {}, 'When the list ends'),
        field('Go through the list', select(
          [[1, 'Once'], [2, '2 times'], [3, '3 times'], [4, '4 times'], [5, '5 times'], [6, '6 times'], [8, '8 times'], [10, '10 times'], [0, 'Keep going until I stop it']],
          s.repeat, (v) => { s.repeat = Number(v); changed(); },
        )),
        field('Sound at the very end', soundSelect(s.endSound, (v) => { s.endSound = v; changed(); })),
        checkbox('Beep for the last 3 seconds of each timer', s.countdown, (v) => { s.countdown = v; changed(); }),
        checkbox('Show “Next” underneath', s.showNext, (v) => { s.showNext = v; changed(); }),
        checkbox('Show the row of all the timers', s.showStrip, (v) => { s.showStrip = v; changed(); }),
        h('p', { class: 'hint' }, 'Tap a timer in the row to jump to it. ⏮ goes back to the start of this timer; tap it again for the one before.'),
        h('p', { class: 'hint' }, 'Pictures stay in this browser and go in saved project files, but not in share links (the emoji shows instead).'),
      );
    }

    return {
      destroy() { cancelAnimationFrame(raf); offTick(); unbook(); },
      openSettings: drawSettings,
      closeSettings() { openPicker = null; draw(); },
    };
  },
};
