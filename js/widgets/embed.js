import { h } from '../util.js';
import { panel, textInput, field, checkbox } from './_common.js';
import { onHush } from '../attention.js';

/** Accept links typed without https:// (e.g. "youtube.com/watch?v=…" or "www.abc.net.au"). */
export function normaliseURL(raw) {
  let t = String(raw || '').trim();
  if (!t) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(t)) t = `https://${t.replace(/^\/+/, '')}`;
  if (/\s/.test(t.replace(/\s+$/, ''))) return null;   // words with spaces aren't a link
  try {
    const u = new URL(t);
    // a real address has a name with a dot in it (or is localhost)
    if (!/^https?:$/.test(u.protocol) || !(u.hostname.includes('.') || u.hostname === 'localhost') || u.hostname.includes('%')) return null;
    return u;
  } catch {
    return null;
  }
}

// Sites that refuse to be shown inside another page (they send X-Frame-Options / CSP).
// For these we skip the blank frame and offer a pop-up window straight away.
const NO_FRAME = [
  [/^(www\.)?google\.[a-z.]+$/, 'Google Search'],
  [/^mail\.google\.com$/, 'Gmail'],
  [/^classroom\.google\.com$/, 'Google Classroom'],
  [/^(www\.)?(facebook|instagram|linkedin|tiktok|reddit|x|twitter)\.com$/, 'This social media site'],
  [/^(www\.)?(kahoot\.it|kahoot\.com|blooket\.com|gimkit\.com)$/, 'This quiz site'],
  [/^(www\.)?(sentral\.com\.au|education\.nsw\.gov\.au)$/, 'This site'],
];
export function blockedSite(raw) {
  const u = normaliseURL(raw);
  if (!u) return null;
  const host = u.hostname;
  if (/(^|\.)youtube\.com$|^youtu\.be$/.test(host) && !toEmbedURL(raw)?.includes('/embed')) return 'YouTube pages other than a single video or playlist';
  if (host === 'drive.google.com' && !toEmbedURL(raw)?.match(/\/preview|embeddedfolderview/)) return 'This Google Drive page';
  for (const [re, name] of NO_FRAME) if (re.test(host)) return name;
  return null;
}

/** "1:30", "01:02:03", "90" or "90s" → seconds (null if blank/invalid). */
export function parseClock(v) {
  const t = String(v ?? '').trim().replace(/s$/i, '');
  if (!t) return null;
  if (/^\d+$/.test(t)) return Number(t);
  const m = t.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})$/);
  return m ? Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}
export const fmtClock = (sec) => {
  if (sec == null) return '';
  const hh = Math.floor(sec / 3600);
  const mm = Math.floor((sec % 3600) / 60);
  const ss = sec % 60;
  return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`;
};

/** Turn a normal share/watch link into an embeddable URL. Returns null for unsafe links.
 *  clipStart / clipEnd (seconds) play just part of a YouTube video (Vimeo: start only). */
export function toEmbedURL(raw, { privacy = false, clipStart = null, clipEnd = null } = {}) {
  const u = normaliseURL(raw);
  if (!u) return null;
  const host = u.hostname.replace(/^www\.|^m\./, '');
  // The standard player is the one school web filters allow; the "no cookie" one is optional.
  const yt = privacy ? 'https://www.youtube-nocookie.com/embed/' : 'https://www.youtube.com/embed/';

  // YouTube
  if (host === 'youtube.com' || host === 'youtu.be' || host === 'youtube-nocookie.com' || host === 'music.youtube.com') {
    let id = null;
    if (host === 'youtu.be') id = u.pathname.slice(1);
    else if (u.pathname.startsWith('/watch')) id = u.searchParams.get('v');
    else {
      const m = u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]+)/);
      if (m) id = m[1];
    }
    const list = u.searchParams.get('list');
    const t = u.searchParams.get('t') || u.searchParams.get('start');
    // t=90, t=90s, t=1m30s, t=1h2m3s
    let start = 0;
    if (t) {
      const parts = String(t).match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
      start = parts ? (Number(parts[1] || 0) * 3600 + Number(parts[2] || 0) * 60 + Number(parts[3] || 0)) : parseInt(t, 10) || 0;
    }
    const params = new URLSearchParams({ rel: '0', playsinline: '1', enablejsapi: '1' });
    const from = clipStart ?? start;
    if (from) params.set('start', from);
    if (clipEnd && clipEnd > (from || 0)) params.set('end', clipEnd);
    if (location.origin.startsWith('http')) params.set('origin', location.origin);
    if (id) {
      if (list) params.set('list', list);
      return `${yt}${id}?${params}`;
    }
    if (list) return `${yt}videoseries?list=${list}`;
  }

  // Google Drive files (video, audio, PDF, images) and folders
  if (host === 'drive.google.com') {
    const folder = u.pathname.match(/\/folders\/([\w-]+)/);
    if (folder) return `https://drive.google.com/embeddedfolderview?id=${folder[1]}#grid`;
    const m = u.pathname.match(/\/file\/d\/([\w-]+)/) || [null, u.searchParams.get('id')];
    if (m[1]) return `https://drive.google.com/file/d/${m[1]}/preview`;
  }

  // Google Docs / Slides / Sheets / Forms
  if (host === 'docs.google.com') {
    const m = u.pathname.match(/^\/(document|presentation|spreadsheets|forms)\/d\/(e\/)?([\w-]+)/);
    if (m) {
      const [, kind, pub, id] = m;
      if (kind === 'presentation') return `https://docs.google.com/presentation/d/${pub || ''}${id}/embed?start=false&loop=false`;
      if (kind === 'forms') return `https://docs.google.com/forms/d/${pub || ''}${id}/viewform?embedded=true`;
      return `https://docs.google.com/${kind}/d/${pub || ''}${id}/preview`;
    }
  }

  // Vimeo
  if (host === 'vimeo.com') {
    const m = u.pathname.match(/^\/(\d+)/);
    if (m) return `https://player.vimeo.com/video/${m[1]}${clipStart ? `#t=${clipStart}s` : ''}`;
  }

  // Canva designs
  if (host === 'canva.com' && u.pathname.includes('/design/')) {
    const base = u.pathname.replace(/\/(view|edit|watch).*$/, '');
    return `https://www.canva.com${base}/view?embed`;
  }

  // Spotify
  if (host === 'open.spotify.com' && !u.pathname.startsWith('/embed')) {
    return `https://open.spotify.com/embed${u.pathname}`;
  }

  return u.href;
}

export default {
  type: 'embed',
  title: 'Video / Web',
  icon: '🎬',
  group: 'core',
  size: [560, 360],
  hasSettings: true,
  defaultState: () => ({ url: '', privacy: false, clipStart: null, clipEnd: null }),

  mount(ctx) {
    const s = ctx.state;
    const frameHost = h('div', { class: 'embed-host' });
    const urlIn = h('input', { type: 'url', placeholder: 'Paste a YouTube, Google Drive, Slides or web link', 'aria-label': 'Link' });
    const err = h('p', { class: 'error', hidden: true }, 'That doesn’t look like a web address. Paste the whole link from the address bar — e.g. https://www.youtube.com/watch?v=… or www.abc.net.au.');
    const empty = h('div', { class: 'empty' },
      err,
      h('p', {}, 'Show a video or web page'),
      h('div', { class: 'row stretch' }, urlIn, h('button', { class: 'btn primary', onclick: () => setURL(urlIn.value) }, 'Show')),
      h('p', { class: 'hint' }, 'YouTube · Google Drive · Slides · Docs · Vimeo · Canva · Spotify · most websites'),
    );
    const blockedCard = h('div', { class: 'empty embed-blocked', hidden: true });
    // What's happening, in plain words: loading, taking too long, or a problem the player told us about.
    const status = h('div', { class: 'embed-status', role: 'status', hidden: true });
    const helpBtn = h('button', { class: 'btn small', title: 'Can’t see it?', onclick: () => showHelp() }, '❓ Can’t see it?');
    const bar = h('div', { class: 'embed-bar' },
      helpBtn,
      h('span', { class: 'embed-bar-gap' }),
      h('button', { class: 'btn small', onclick: () => popup() }, '↗ Pop-up window'),
      h('button', { class: 'btn small', onclick: () => newTab() }, '⧉ New tab'),
      h('button', { class: 'btn small', 'aria-label': 'Reload', title: 'Reload', onclick: () => { frameHost.replaceChildren(); render(); } }, '⟳'),
    );
    urlIn.addEventListener('keydown', (e) => e.key === 'Enter' && setURL(urlIn.value));
    ctx.view.append(h('div', { class: 'embed' }, empty, blockedCard, frameHost, status, bar));

    const hostName = () => normaliseURL(s.url)?.hostname.replace(/^www\./, '') || 'this site';
    function say(kind, title, text, actions = []) {
      status.className = `embed-status ${kind}`;
      status.replaceChildren(h('b', {}, title), text ? h('span', {}, text) : null, actions.length ? h('div', { class: 'row' }, ...actions, h('button', { class: 'btn small', onclick: () => (status.hidden = true) }, 'OK')) : null);
      status.hidden = false;
    }
    const openBtns = () => [h('button', { class: 'btn small primary', onclick: popup }, '↗ Open in a pop-up window'), h('button', { class: 'btn small', onclick: newTab }, '⧉ New tab')];
    function showHelp() {
      say('info', 'Can’t see it?', ` Some websites don’t allow other pages to show them (you’ll see a blank box, a grey sad face or “refused to connect”). That’s the website’s choice, not a fault here — open it in a pop-up window instead, which sits on top of your board. If it never loads at all, the school network may be blocking ${hostName()}.`, openBtns());
    }
    // Loading: if nothing has arrived after 15 seconds, the network is probably blocking it.
    let slowTimer = null;
    function watchLoading(frame) {
      clearTimeout(slowTimer);
      say('loading', `Loading ${hostName()}…`, '');
      let loaded = false;
      frame.addEventListener('load', () => { loaded = true; clearTimeout(slowTimer); if (status.classList.contains('loading')) status.hidden = true; ytListen(frame); });
      slowTimer = setTimeout(() => {
        if (!loaded) say('warn', 'This is taking a long time.', ` The school network may be blocking ${hostName()}, or the site is slow. Try a pop-up window — or ask IT to unblock ${hostName()}.`, openBtns());
      }, 15000);
    }
    // YouTube tells us when a video can't play here.
    const YT_ERRORS = {
      2: ['That YouTube link isn’t quite right.', ' Copy the link again from the video’s Share button.'],
      5: ['This video can’t play here.', ' Try opening it on YouTube.'],
      100: ['This video isn’t available.', ' It may have been removed or made private.'],
      101: ['The video’s owner doesn’t allow it to be played on other websites.', ' It will play on YouTube itself.'],
      150: ['The video’s owner doesn’t allow it to be played on other websites.', ' It will play on YouTube itself.'],
      153: ['YouTube couldn’t check where this video is being played.', ' Try opening it on YouTube.'],
    };
    function ytListen(frame) {
      if (!/youtube(-nocookie)?\.com\/embed/.test(frame.src)) return;
      try { frame.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: ctx.rec.id }), '*'); } catch { /* ignore */ }
    }
    const onMessage = (e) => {
      const frame = frameHost.firstChild;
      if (!frame || e.source !== frame.contentWindow || !/youtube/.test(e.origin)) return;
      let d;
      try { d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch { return; }
      const state = d?.event === 'onStateChange' ? d.info : d?.event === 'infoDelivery' ? d.info?.playerState : undefined;
      if (typeof state === 'number') ytPlaying = state === 1 || state === 3;
      if (d?.event === 'onError') {
        const [title, text] = YT_ERRORS[d.info] || ['This video can’t play here.', ' Try opening it on YouTube.'];
        say('error', title, text, [h('button', { class: 'btn small primary', onclick: newTab }, '▶ Open on YouTube')]);
      }
    };
    window.addEventListener('message', onMessage);

    // "Eyes on me" pauses a playing YouTube video, and plays it again afterwards.
    let ytPlaying = false, ytHushed = false;
    const ytCommand = (func) => { try { frameHost.firstChild?.contentWindow?.postMessage(JSON.stringify({ event: 'command', func, args: [] }), '*'); } catch { /* ignore */ } };
    const offHush = onHush((on) => {
      if (on) { if (ytPlaying) { ytHushed = true; ytCommand('pauseVideo'); } }
      else if (ytHushed) { ytHushed = false; ytCommand('playVideo'); }
    });

    const pageURL = () => normaliseURL(s.url)?.href;
    function newTab() {
      const u = pageURL();
      if (u) window.open(u, '_blank', 'noopener');
    }
    /** Open the page in its own small window that can sit over the board. */
    function popup() {
      const u = pageURL();
      if (!u) return;
      const w = Math.round(Math.min(1200, screen.availWidth * 0.65));
      const hh = Math.round(Math.min(860, screen.availHeight * 0.7));
      const left = Math.round((screen.availWidth - w) / 2);
      const top = Math.round((screen.availHeight - hh) / 2);
      const win = window.open(u, 'mcs-popup', `popup=yes,width=${w},height=${hh},left=${left},top=${top}`);
      if (!win) window.open(u, '_blank', 'noopener'); // pop-ups blocked: fall back to a tab
    }

    function setURL(v) {
      s.url = v.trim();
      ctx.save();
      render();
    }
    function render() {
      const blocked = s.url ? blockedSite(s.url) : null;
      const src = s.url && !blocked ? toEmbedURL(s.url, { privacy: s.privacy, clipStart: s.clipStart, clipEnd: s.clipEnd }) : null;
      empty.hidden = !!(src || blocked);
      blockedCard.hidden = !blocked;
      frameHost.hidden = !src;
      bar.hidden = !src;
      err.hidden = !(s.url && !src && !blocked);
      if (blocked) {
        const isYT = /youtu/.test(s.url);
        blockedCard.replaceChildren(
          h('p', {}, `🚫 ${blocked} can’t be shown inside another page.`),
          h('div', { class: 'row' },
            h('button', { class: 'btn primary', onclick: popup }, '↗ Open in a pop-up window'),
            h('button', { class: 'btn', onclick: newTab }, '⧉ New tab'),
            h('button', { class: 'btn', onclick: () => { s.url = ''; urlIn.value = ''; ctx.save(); render(); } }, 'Try another link'),
          ),
          h('p', { class: 'hint' }, isYT
            ? 'Tip: open the video itself and copy its link (youtube.com/watch?v=… or youtu.be/…) — single videos and playlists play right here.'
            : 'The pop-up window sits on top of your board and can be moved and resized.'),
        );
      }
      helpBtn.hidden = !src;
      if (!src) {
        frameHost.replaceChildren();
        status.hidden = true;
        clearTimeout(slowTimer);
        return;
      }
      if (frameHost.firstChild?.src === src) return;
      const frame = h('iframe', {
        src,
        title: 'Embedded content',
        allow: 'autoplay; encrypted-media; fullscreen; picture-in-picture; clipboard-write; web-share',
        allowfullscreen: true,
        referrerpolicy: 'strict-origin-when-cross-origin',
      });
      frameHost.replaceChildren(frame);
      watchLoading(frame);
    }
    render();

    return {
      openSettings() {
        panel(ctx, 'Video / web settings',
          field('Link', textInput(s.url, (v) => { s.url = v.trim(); ctx.save(); }, { placeholder: 'https://…' })),
          h('div', { class: 'row' },
            field('Start at (m:ss)', textInput(fmtClock(s.clipStart), (v) => { s.clipStart = parseClock(v); ctx.save(); }, { placeholder: '0:00', inputmode: 'numeric' })),
            field('Stop at (m:ss)', textInput(fmtClock(s.clipEnd), (v) => { s.clipEnd = parseClock(v); ctx.save(); }, { placeholder: 'the end', inputmode: 'numeric' })),
          ),
          h('p', { class: 'hint' }, 'Play just part of a video, e.g. start 1:30, stop 2:45. Works for YouTube; Vimeo can use a start time only. Leave blank for the whole video.'),
          checkbox('YouTube privacy mode (youtube-nocookie.com — some school filters block it)', !!s.privacy, (v) => { s.privacy = v; ctx.save(); }),
          h('p', { class: 'hint' }, 'Google Drive, Docs and Slides files must be shared as “Anyone with the link”. Some websites (Google Search, Gmail, Kahoot, social media…) refuse to be shown inside other pages — use the pop-up window for those.'),
          h('div', { class: 'row' },
            h('button', { class: 'btn', onclick: popup }, '↗ Open in pop-up window'),
            h('button', { class: 'btn', onclick: newTab }, '⧉ Open in new tab'),
          ),
        );
      },
      closeSettings: render,
      destroy() { offHush(); clearTimeout(slowTimer); window.removeEventListener('message', onMessage); },
    };
  },
};
