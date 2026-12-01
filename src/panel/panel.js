'use strict';
// Tabby's assistant panels. One page, one view per panel (?view=...). The main process owns all
// data; panels render a snapshot (ctx) and send requests through window.api.invoke().
// User-provided text is only ever inserted with textContent (see h()), never as HTML.

const T = window.TabbyTime;
const VIEW = new URLSearchParams(location.search).get('view');
const root = document.getElementById('root');
let ctx = null;    // snapshot from main: reminders, deadlines, workspaces, notes, settings, ...
let params = {};   // what this panel was opened with
let S = {};        // view-local state (form fields etc.)

// ------------------------------------------------------------------ tiny DOM helper
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else if (k === 'style') el.style.cssText = v; // CSSOM is allowed by the strict CSP; style="" attributes are not
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

const cleanErr = e => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
async function call(channel, payload) {
  try { return { ok: true, value: await window.api.invoke(channel, payload) }; }
  catch (e) { return { ok: false, error: cleanErr(e) }; }
}

function card(title, sub, body, foot) {
  return h('div', { class: 'card', id: 'card' },
    h('div', { class: 'head' },
      h('h1', { text: title }),
      sub ? h('span', { class: 'sub', text: sub }) : null,
      h('button', { class: 'x', title: 'Close (Esc)', 'aria-label': 'Close', 'data-t': 'close', onclick: () => window.api.close() }, '\u00d7')),
    h('div', { class: 'body' }, body),
    foot ? h('div', { class: 'foot' }, foot) : null);
}

const btn = (label, onclick, cls = '', t = null, extra = {}) =>
  h('button', Object.assign({ class: 'b ' + cls, type: 'button', onclick, 'data-t': t }, extra), label);

function msgLine(m) {
  if (!m) return null;
  return h('div', { class: 'msg ' + (m.ok ? 'ok' : 'err'), 'data-t': 'msg', role: 'status', text: m.text });
}

function render() {
  if (!ctx) return;
  const v = VIEWS[VIEW];
  root.replaceChildren(v.render());
  fit();
  if (v.after) v.after();
}

let fitRaf = 0;
function fit() {
  cancelAnimationFrame(fitRaf);
  fitRaf = requestAnimationFrame(() => {
    const c = document.getElementById('card');
    if (c) window.api.resize(Math.ceil(c.getBoundingClientRect().height) + 16);
  });
}
new ResizeObserver(() => fit()).observe(root);

function initView() { const v = VIEWS[VIEW]; S = v.init ? v.init() : {}; }

window.api.onInit(d => { ctx = d.ctx; params = d.params || {}; T.setOffset(ctx.clockOffset); initView(); render(); });
window.api.onParams(d => { ctx = d.ctx; params = d.params || {}; T.setOffset(ctx.clockOffset); initView(); render(); });
window.api.onData(d => {
  ctx = d; T.setOffset(ctx.clockOffset);
  const v = VIEWS[VIEW];
  if (v.live && !(v.busy && v.busy())) render();
  else if (v.onData) v.onData();
});

// ------------------------------------------------------------------ shared bits
const LINK_TYPES = [['url', 'Website'], ['file', 'File'], ['folder', 'Folder'], ['app', 'App']];
const placeholderFor = t => ({ url: 'https://\u2026', file: 'C:\\path\\to\\file.pdf', folder: 'C:\\path\\to\\folder', app: 'C:\\path\\to\\program.exe' }[t] || '');

// edits st.link = {type, target}
function linkEditor(st, opts = {}) {
  const types = LINK_TYPES.filter(([k]) => k !== 'app' || opts.app);
  if (!st.link) st.link = { type: 'url', target: '' };
  const input = h('input', {
    type: 'text', value: st.link.target, placeholder: placeholderFor(st.link.type), 'data-t': opts.t || 'link',
    oninput: e => { st.link.target = e.target.value; },
  });
  const browse = st.link.type === 'url' ? null : btn('Browse\u2026', async () => {
    const r = await call('pick', { type: st.link.type });
    if (r.ok && r.value) { st.link.target = r.value; input.value = r.value; }
  }, 'sm');
  return h('div', null,
    h('div', { class: 'seg', role: 'tablist' }, types.map(([k, label]) =>
      h('button', { type: 'button', class: st.link.type === k ? 'on' : '', 'data-t': (opts.t || 'link') + '-type-' + k,
        onclick: () => { st.link.type = k; render(); } }, label))),
    h('div', { class: 'row', style: 'margin-top:6px' }, input, browse));
}

function dueText(t) {
  const now = T.now();
  if (t < now) return { text: 'Overdue by ' + T.relative(t, now).replace(/ ago$/, ''), red: true };
  const dd = T.dayDiff(t, now);
  if (dd === 0) return { text: `Today ${T.fmtTime(t)} \u00b7 ${T.relative(t, now)}` };
  if (dd === 1) return { text: `Tomorrow ${T.fmtTime(t)}` };
  return { text: `${T.fmtFull(t)} \u00b7 in ${dd} days` };
}

const linkLabel = l => !l ? '' : (l.type === 'url' ? l.target : l.target.split(/[\\/]/).filter(Boolean).pop() || l.target);
const linkIcon = l => !l ? '' : ({ url: '\u{1F517}', file: '\u{1F4C4}', folder: '\u{1F4C1}', app: '\u{1F5A5}' }[l.type] || '\u{1F517}');
const fireTime = r => r.snoozedUntil || r.due;

function spotifyLinkOk(s) {
  return /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(playlist|album|artist|track|episode|show)\/[A-Za-z0-9]{22}(?:[/?#].*)?$/i.test(s) ||
    /^spotify:(playlist|album|artist|track|episode|show):[A-Za-z0-9]{22}$/i.test(s);
}

// ------------------------------------------------------------------ views
const VIEWS = {};

// ---------- 1. Remind me about this
VIEWS.reminder = {
  busy: () => true,
  init() {
    const st = { id: null, title: '', date: '', time: '', link: { type: 'url', target: '' }, deadlineId: null, deadlineTitle: null, fromClipboard: false, msg: null };
    if (params.id) {
      const r = ctx.reminders.find(x => x.id === params.id);
      if (r) Object.assign(st, { id: r.id, title: r.title, date: T.fmtDate(r.due), time: T.fmtTime(r.due), link: r.link ? Object.assign({}, r.link) : st.link, deadlineId: r.deadlineId });
    } else if (params.prefill) {
      const p = params.prefill;
      Object.assign(st, { title: p.title || '', deadlineId: p.deadlineId || null, deadlineTitle: p.deadlineTitle || null });
      if (p.due) { st.date = T.fmtDate(p.due); st.time = T.fmtTime(p.due); }
      if (p.link) st.link = Object.assign({}, p.link);
    } else if (params.clipboardLink) {
      st.link = { type: 'url', target: params.clipboardLink };
      st.fromClipboard = true;
    }
    if (st.deadlineId && !st.deadlineTitle) { const dl = ctx.deadlines.find(d => d.id === st.deadlineId); if (dl) st.deadlineTitle = dl.title; }
    return st;
  },
  render() {
    const st = S;
    const prev = h('div', { class: 'preview', 'data-t': 'preview', 'aria-live': 'polite' });
    const updatePreview = () => {
      prev.className = 'preview';
      prev.replaceChildren();
      if (!st.date.trim() && !st.time.trim()) { prev.append('Pick a quick option, or type a date and time.'); return; }
      if (!T.parseDate(st.date)) { prev.className = 'preview bad'; prev.append('Date must be DD/MM/YYYY, e.g. 05/12/2026.'); return; }
      if (!T.parseTime(st.time)) { prev.className = 'preview bad'; prev.append('Time must be 24-hour HH:MM, e.g. 14:30.'); return; }
      const at = T.combine(st.date, st.time);
      prev.append('Scheduled for ', h('strong', { text: T.fmtFull(at), 'data-t': 'scheduled' }), ' \u00b7 ' + T.relative(at));
      if (at <= T.now()) { prev.className = 'preview warn'; prev.append(' \u2014 that\u2019s in the past, so it will alert straight away.'); }
    };
    const dateIn = h('input', { type: 'text', class: 'w-date', value: st.date, placeholder: 'DD/MM/YYYY', 'data-t': 'date', 'aria-label': 'Date (DD/MM/YYYY)',
      oninput: e => { st.date = e.target.value; updatePreview(); }, onkeydown: enter });
    const timeIn = h('input', { type: 'text', class: 'w-time', value: st.time, placeholder: 'HH:MM', 'data-t': 'time', 'aria-label': 'Time (24-hour HH:MM)',
      oninput: e => { st.time = e.target.value; updatePreview(); }, onkeydown: enter });
    function enter(e) { if (e.key === 'Enter') save(); }
    async function save() {
      const title = st.title.trim();
      if (!title) { st.msg = { ok: false, text: 'Give the reminder a title.' }; return render(); }
      const at = T.combine(st.date, st.time);
      if (at == null) { st.msg = { ok: false, text: 'Choose when: DD/MM/YYYY and HH:MM (24-hour).' }; return render(); }
      const r = await call('reminder:save', { id: st.id, title, due: at, link: st.link.target.trim() ? st.link : null, deadlineId: st.deadlineId });
      if (!r.ok) { st.msg = { ok: false, text: r.error }; return render(); }
      st.msg = { ok: true, text: `Saved \u2713 Tabby will remind you ${T.fmtFull(at)}.` };
      render();
      setTimeout(() => window.api.close(), 1100);
    }
    updatePreview();
    const presets = T.presets(T.now());
    return card(st.id ? 'Edit reminder' : 'Remind me about this', null, [
      st.deadlineTitle ? h('div', { class: 'hint' }, '\u{1F4C5} For deadline: ', h('strong', { text: st.deadlineTitle })) : null,
      h('label', { class: 'f', for: 'title' }, 'What should I remind you about?'),
      h('input', { type: 'text', id: 'title', 'data-t': 'title', value: st.title, placeholder: 'e.g. Apply for the Arm summer placement',
        oninput: e => { st.title = e.target.value; }, onkeydown: enter }),
      h('label', { class: 'f' }, 'When'),
      h('div', { class: 'chips quick' }, presets.map(p => h('button', {
        type: 'button', class: 'chip', 'data-t': 'preset-' + p.key, title: T.fmtFull(p.at),
        onclick: () => { st.date = T.fmtDate(p.at); st.time = T.fmtTime(p.at); dateIn.value = st.date; timeIn.value = st.time; updatePreview(); },
      }, p.label))),
      h('div', { class: 'row', style: 'margin-top:6px' }, dateIn, timeIn),
      prev,
      h('label', { class: 'f' }, 'Website, file or folder (optional)'),
      linkEditor(st),
      st.fromClipboard ? h('div', { class: 'hint' }, 'Filled in from the link you copied. ', h('button', { class: 'link', type: 'button', onclick: () => { st.link = { type: 'url', target: '' }; st.fromClipboard = false; render(); } }, 'Clear')) : null,
      msgLine(st.msg),
    ], [h('span', { class: 'grow' }, 'DD/MM/YYYY \u00b7 24-hour'), btn('Cancel', () => window.api.close(), '', 'cancel'), btn('Save reminder', save, 'primary', 'save')]);
  },
  after() { const t = document.querySelector('[data-t=title]'); if (t && !S.title) t.focus(); },
};

// reminder row used by the list + alert views
function reminderCard(r, { alert } = {}) {
  const at = fireTime(r);
  const m = r.status === 'done' ? `Done ${T.fmtFull(r.doneAt || r.due)}`
    : r.alerting ? `${r.missed ? 'Missed \u00b7 was due' : 'Due'} ${T.fmtFull(r.alertedFor || at)} \u00b7 ${T.relative(r.alertedFor || at)}`
    : r.snoozedUntil ? `Snoozed until ${T.fmtFull(r.snoozedUntil)} \u00b7 ${T.relative(r.snoozedUntil)}`
    : `${T.fmtFull(at)} \u00b7 ${T.relative(at)}`;
  const act = async (action, arg) => {
    const res = await call('reminder:action', { id: r.id, action, arg });
    const ok = res.ok && res.value && res.value.ok !== false;
    S.rowMsg = { id: r.id, ok, text: ok ? (res.value && res.value.message) || 'Opened' : (res.error || (res.value && res.value.message) || 'Couldn\u2019t do that.') };
    render();
  };
  const acts = [];
  if (r.link && r.status !== 'done') acts.push(btn(linkIcon(r.link) + ' Open', () => act('open'), 'sm', 'open'));
  if (r.status !== 'done') {
    if (alert || r.alerting) {
      acts.push(btn('Snooze 10 min', () => act('snooze', 10), 'sm', 'snooze'));
      acts.push(btn('1 hour', () => act('snooze', 60), 'sm', 'snooze60'));
      acts.push(btn('Tomorrow 09:00', () => act('snooze', 'tomorrow'), 'sm', 'snooze-tomorrow'));
    }
    acts.push(btn('\u2713 Done', () => act('done'), 'sm primary', 'done'));
  }
  if (!alert) {
    acts.push(btn('Edit', () => call('reminder:form', { id: r.id }), 'sm', 'edit'));
    acts.push(btn('Delete', async () => { await call('reminder:delete', r.id); }, 'sm danger', 'delete'));
  }
  return h('div', { class: 'item' + (r.alerting && r.status !== 'done' ? ' overdue' : '') + (r.status === 'done' ? ' done' : ''), 'data-t': 'reminder', 'data-id': r.id },
    h('div', { class: 't' }, r.title, r.missed && r.alerting ? h('span', { class: 'badge' }, 'MISSED') : null),
    h('div', { class: 'm' + (r.alerting && r.status !== 'done' ? ' red' : '') }, m),
    r.link ? h('div', { class: 'm' }, linkIcon(r.link) + ' ' + linkLabel(r.link)) : null,
    h('div', { class: 'acts' }, acts),
    S.rowMsg && S.rowMsg.id === r.id ? msgLine(S.rowMsg) : null);
}

// ---------- reminder alert (passive: never takes keyboard focus)
VIEWS.alert = {
  live: true,
  init: () => ({ rowMsg: null }),
  render() {
    const due = ctx.reminders.filter(r => r.status === 'pending' && r.alerting).sort((a, b) => fireTime(a) - fireTime(b));
    const recent = S.rowMsg ? ctx.reminders.find(r => r.id === S.rowMsg.id && !(r.status === 'pending' && r.alerting)) : null;
    if (!due.length) {
      // close shortly - unless another reminder comes due in the meantime
      setTimeout(() => { if (!ctx.reminders.some(r => r.status === 'pending' && r.alerting)) window.api.close(); }, recent ? 1600 : 50);
      return card('All caught up', null, [S.rowMsg ? msgLine(S.rowMsg) : h('div', { class: 'empty' }, 'No reminders due.')]);
    }
    const missed = due.filter(r => r.missed).length;
    const title = missed ? 'Missed while Tabby was away' : (due.length > 1 ? `${due.length} reminders` : 'Reminder');
    return card(title, missed && missed !== due.length ? `${due.length} due` : null, [
      due.map(r => reminderCard(r, { alert: true })),
      recent ? msgLine(S.rowMsg) : null,
    ]);
  },
};

// ---------- all reminders
VIEWS.reminders = {
  live: true,
  init: () => ({ showDone: false, rowMsg: null }),
  render() {
    const pending = ctx.reminders.filter(r => r.status === 'pending');
    const due = pending.filter(r => r.alerting).sort((a, b) => fireTime(a) - fireTime(b));
    const upcoming = pending.filter(r => !r.alerting).sort((a, b) => fireTime(a) - fireTime(b));
    const done = ctx.reminders.filter(r => r.status === 'done').sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0)).slice(0, 8);
    return card('Reminders', `${pending.length} active`, [
      due.length ? [h('div', { class: 'section' }, 'Due now'), due.map(r => reminderCard(r))] : null,
      h('div', { class: 'section' }, 'Upcoming'),
      upcoming.length ? upcoming.map(r => reminderCard(r)) : h('div', { class: 'empty' }, 'Nothing scheduled.'),
      done.length ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: S.showDone, onchange: e => { S.showDone = e.target.checked; render(); } }), 'Show recently completed') : null,
      S.showDone ? done.map(r => reminderCard(r)) : null,
    ], [btn('+ New reminder', () => call('reminder:form', {}), 'primary', 'new')]);
  },
};

// ---------- 2. What's due next?
const KIND_LABEL = { module: '\u{1F4D8} Module', placement: '\u{1F4BC} Placement' };

function deadlineCard(dl, full) {
  const dt = dueText(dl.due);
  const rem = dl.reminderId && ctx.reminders.find(r => r.id === dl.reminderId && r.status === 'pending');
  return h('div', { class: 'item' + (dt.red && !dl.done ? ' overdue' : '') + (dl.done ? ' done' : ''), 'data-t': 'deadline', 'data-id': dl.id },
    h('div', { class: 't' },
      h('span', { class: 'tag ' + dl.kind, text: dl.group || KIND_LABEL[dl.kind] }),
      dl.title,
      dt.red && !dl.done ? h('span', { class: 'badge', 'data-t': 'overdue' }, 'OVERDUE') : null),
    h('div', { class: 'm' + (dt.red && !dl.done ? ' red' : '') }, dl.done ? `Completed ${T.fmtFull(dl.doneAt || dl.due)}` : dt.text),
    dl.nextAction ? h('div', { class: 'next' }, h('strong', null, 'Next: '), dl.nextAction) : null,
    full && dl.link ? h('div', { class: 'm' }, linkIcon(dl.link) + ' ' + linkLabel(dl.link)) : null,
    rem ? h('div', { class: 'm' }, '\u23F0 Reminder ' + T.fmtFull(fireTime(rem))) : null,
    full ? h('div', { class: 'acts' },
      dl.done
        ? btn('Undo', () => call('deadline:complete', { id: dl.id, done: false }), 'sm', 'undo')
        : btn('\u2713 Done', () => call('deadline:complete', { id: dl.id, done: true }), 'sm primary', 'complete'),
      !dl.done ? btn(rem ? '\u23F0 Change reminder' : '\u23F0 Remind me', () => rem ? call('reminder:form', { id: rem.id }) : call('deadline:remind', dl.id), 'sm', 'remind') : null,
      dl.link ? btn(linkIcon(dl.link) + ' Open', async () => { const r = await call('open', dl.link); if (!r.ok || (r.value && !r.value.ok)) { S.msg = { ok: false, text: r.error || r.value.message }; render(); } }, 'sm', 'open') : null,
      btn('Edit', () => { S.edit = editState(dl); render(); }, 'sm', 'edit')) : null);
}

function editState(dl) {
  if (!dl) return { id: null, title: '', kind: 'module', group: '', date: '', time: '23:59', nextAction: '', link: { type: 'url', target: '' }, remind: false, msg: null };
  return { id: dl.id, title: dl.title, kind: dl.kind, group: dl.group, date: T.fmtDate(dl.due), time: T.fmtTime(dl.due), nextAction: dl.nextAction,
           link: dl.link ? Object.assign({}, dl.link) : { type: 'url', target: '' }, remind: false, msg: null };
}

function deadlineForm() {
  const st = S.edit;
  const groups = [...new Set(ctx.deadlines.filter(d => d.kind === st.kind && d.group).map(d => d.group))];
  async function save() {
    const due = T.combine(st.date, st.time || '23:59');
    if (!st.title.trim()) { st.msg = { ok: false, text: 'Give the deadline a title.' }; return render(); }
    if (due == null) { st.msg = { ok: false, text: 'Due date must be DD/MM/YYYY and time HH:MM (24-hour).' }; return render(); }
    const r = await call('deadline:save', { id: st.id, title: st.title, kind: st.kind, group: st.group, due, nextAction: st.nextAction, link: st.link.target.trim() ? st.link : null });
    if (!r.ok) { st.msg = { ok: false, text: r.error }; return render(); }
    const remind = st.remind;
    S.edit = null;
    S.msg = { ok: true, text: 'Saved \u2713' };
    render();
    if (remind) call('deadline:remind', r.value.id);
  }
  const f = (label, key, ph, t) => [h('label', { class: 'f' }, label),
    h('input', { type: 'text', value: st[key], placeholder: ph, 'data-t': t || key, oninput: e => { st[key] = e.target.value; } })];
  return card(st.id ? 'Edit deadline' : 'New deadline', null, [
    f('Title', 'title', st.kind === 'placement' ? 'e.g. Arm \u2014 Software Engineering Placement' : 'e.g. C++ coursework'),
    h('label', { class: 'f' }, 'For'),
    h('div', { class: 'seg' }, ['module', 'placement'].map(k => h('button', { type: 'button', class: st.kind === k ? 'on' : '', 'data-t': 'kind-' + k, onclick: () => { st.kind = k; render(); } }, KIND_LABEL[k]))),
    h('label', { class: 'f' }, st.kind === 'placement' ? 'Company / application' : 'Module'),
    h('input', { type: 'text', list: 'groups', value: st.group, 'data-t': 'group', placeholder: st.kind === 'placement' ? 'e.g. Arm' : 'e.g. C++ Programming', oninput: e => { st.group = e.target.value; } }),
    h('datalist', { id: 'groups' }, groups.map(g => h('option', { value: g }))),
    h('label', { class: 'f' }, 'Due'),
    h('div', { class: 'row' },
      h('input', { type: 'text', class: 'w-date', value: st.date, placeholder: 'DD/MM/YYYY', 'data-t': 'date', oninput: e => { st.date = e.target.value; } }),
      h('input', { type: 'text', class: 'w-time', value: st.time, placeholder: 'HH:MM', 'data-t': 'time', oninput: e => { st.time = e.target.value; } })),
    f('Next action', 'nextAction', st.kind === 'placement' ? 'e.g. tailor the CV to the job spec' : 'e.g. finish testing the return-book function', 'next'),
    h('label', { class: 'f' }, 'Link or file (optional)'),
    linkEditor(st),
    !st.id ? h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-t': 'also-remind', checked: st.remind, onchange: e => { st.remind = e.target.checked; } }), 'Set a reminder for this after saving') : null,
    msgLine(st.msg),
  ], [
    st.id ? btn('Delete', async () => { await call('deadline:delete', st.id); S.edit = null; render(); }, 'danger', 'delete') : null,
    h('span', { class: 'grow' }),
    btn('Cancel', () => { S.edit = null; render(); }, '', 'cancel'),
    btn('Save', save, 'primary', 'save'),
  ]);
}

VIEWS.deadlines = {
  live: true,
  busy: () => !!S.edit,
  init: () => ({ kind: 'all', group: '', showDone: false, edit: params.add ? editState(null) : null, msg: null }),
  render() {
    if (S.edit) return deadlineForm();
    const open = ctx.deadlines.filter(d => !d.done).sort((a, b) => a.due - b.due);
    const next3 = open.slice(0, 3);
    const overdue = open.filter(d => d.due < T.now()).length;
    const groups = [...new Set(ctx.deadlines.filter(d => S.kind === 'all' || d.kind === S.kind).map(d => d.group).filter(Boolean))].sort();
    const list = ctx.deadlines
      .filter(d => S.showDone || !d.done)
      .filter(d => S.kind === 'all' || d.kind === S.kind)
      .filter(d => !S.group || d.group === S.group)
      .sort((a, b) => (a.done - b.done) || (a.due - b.due));
    return card('What\u2019s due next?', overdue ? `${overdue} overdue` : `${open.length} open`, [
      next3.length ? h('div', { 'data-t': 'next3' }, next3.map(d => deadlineCard(d, true))) : h('div', { class: 'empty' }, 'No deadlines yet. Add your coursework and applications to see what\u2019s next.'),
      msgLine(S.msg),
      ctx.deadlines.length ? [
        h('div', { class: 'section' }, 'All deadlines'),
        h('div', { class: 'chips' },
          [['all', 'All'], ['module', '\u{1F4D8} Modules'], ['placement', '\u{1F4BC} Placements']].map(([k, l]) =>
            h('button', { type: 'button', class: 'chip' + (S.kind === k ? ' on' : ''), 'data-t': 'filter-' + k, onclick: () => { S.kind = k; S.group = ''; render(); } }, l))),
        h('div', { class: 'row', style: 'margin:6px 0' },
          h('select', { 'data-t': 'filter-group', onchange: e => { S.group = e.target.value; render(); } },
            h('option', { value: '' }, S.kind === 'placement' ? 'All applications' : S.kind === 'module' ? 'All modules' : 'All modules & applications'),
            groups.map(g => h('option', { value: g, selected: S.group === g ? true : null }, g))),
          h('label', { class: 'check', style: 'margin:0;white-space:nowrap' }, h('input', { type: 'checkbox', checked: S.showDone, onchange: e => { S.showDone = e.target.checked; render(); } }), 'Completed')),
        list.length ? h('div', { 'data-t': 'all-list' }, list.map(d => {
          const dt = dueText(d.due);
          return h('div', { class: 'compact', 'data-t': 'deadline-row', 'data-id': d.id },
            h('span', { class: 'tag ' + d.kind, text: d.group || (d.kind === 'module' ? 'Module' : 'Placement') }),
            h('span', { class: 't', style: d.done ? 'text-decoration:line-through;opacity:.6' : '' }, d.title),
            h('span', { class: 'd' + (dt.red && !d.done ? ' red' : '') }, d.done ? 'done' : (dt.red ? 'Overdue' : T.fmtDate(d.due))),
            btn('Edit', () => { S.edit = editState(d); render(); }, 'sm', 'row-edit'));
        })) : h('div', { class: 'empty' }, 'Nothing matches this filter.'),
      ] : null,
    ], [h('span', { class: 'grow' }, 'Dates DD/MM/YYYY \u00b7 24-hour'), btn('+ Add deadline', () => { S.edit = editState(null); render(); }, 'primary', 'add')]);
  },
};

// ---------- 3. Workspaces
const ITEM_TYPES = [['app', 'App'], ['file', 'File'], ['folder', 'Folder'], ['url', 'Website']];

function wsEditState(ws) {
  if (!ws) return { id: null, name: '', items: [], spotifyUrl: '', autoplay: true, msg: null };
  return { id: ws.id, name: ws.name, items: ws.items.map(i => Object.assign({}, i)), spotifyUrl: ws.spotify ? ws.spotify.url : '', autoplay: ws.spotify ? ws.spotify.autoplay : true, msg: null };
}

function workspaceForm() {
  const st = S.edit;
  const spMsg = h('div', { class: 'hint', 'data-t': 'spotify-check' });
  const checkSp = () => {
    const v = st.spotifyUrl.trim();
    spMsg.textContent = !v ? 'Optional. Paste a playlist link from Spotify (Share \u2192 Copy link).'
      : spotifyLinkOk(v) ? '\u2713 Spotify link recognised.' : '\u2717 That isn\u2019t a Spotify link yet.';
    spMsg.style.color = !v ? '' : spotifyLinkOk(v) ? 'var(--ok)' : 'var(--danger)';
  };
  checkSp();
  async function save() {
    const r = await call('workspace:save', { id: st.id, name: st.name, items: st.items, spotify: st.spotifyUrl.trim() ? { url: st.spotifyUrl.trim(), autoplay: st.autoplay } : null });
    if (!r.ok) { st.msg = { ok: false, text: r.error }; return render(); }
    S.edit = null; S.msg = { ok: true, text: `Saved \u201c${r.value.name}\u201d \u2713` }; render();
  }
  return card(st.id ? 'Edit workspace' : 'New workspace', null, [
    h('label', { class: 'f' }, 'Name'),
    h('input', { type: 'text', value: st.name, 'data-t': 'ws-name', placeholder: 'e.g. C++ Lab', oninput: e => { st.name = e.target.value; } }),
    h('label', { class: 'f' }, 'Open these together'),
    st.items.length ? null : h('div', { class: 'hint', style: 'margin:0 0 6px' }, 'Add the apps, files, folders and websites you use for this.'),
    st.items.map((it, i) => h('div', { class: 'edit-row', 'data-t': 'ws-item' },
      h('select', { 'data-t': 'ws-item-type', onchange: e => { it.type = e.target.value; render(); } },
        ITEM_TYPES.map(([k, l]) => h('option', { value: k, selected: it.type === k ? true : null }, l))),
      h('input', { type: 'text', value: it.target, placeholder: placeholderFor(it.type), 'data-t': 'ws-item-target', oninput: e => { it.target = e.target.value; } }),
      it.type === 'url' ? h('span') : btn('\u2026', async () => { const r = await call('pick', { type: it.type }); if (r.ok && r.value) { it.target = r.value; render(); } }, 'sm', 'ws-item-browse', { title: 'Browse' }),
      btn('\u00d7', () => { st.items.splice(i, 1); render(); }, 'sm', 'ws-item-remove', { title: 'Remove', 'aria-label': 'Remove' }))),
    h('div', { class: 'chips' }, ITEM_TYPES.map(([k, l]) => h('button', { type: 'button', class: 'chip', 'data-t': 'ws-add-' + k, onclick: () => { st.items.push({ type: k, target: '' }); render(); } }, '+ ' + l))),
    h('label', { class: 'f' }, '\u{1F3B5} Spotify playlist (optional)'),
    h('input', { type: 'text', value: st.spotifyUrl, 'data-t': 'ws-spotify', placeholder: 'https://open.spotify.com/playlist/\u2026', oninput: e => { st.spotifyUrl = e.target.value; checkSp(); } }),
    spMsg,
    h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-t': 'ws-autoplay', checked: st.autoplay, onchange: e => { st.autoplay = e.target.checked; } }), 'Play it automatically when I open this workspace'),
    !ctx.spotify.connected ? h('div', { class: 'hint' }, 'Tabby opens the playlist in the Spotify app for you; press Play there. (Fully automatic play is an optional extra in Settings.)') : null,
    msgLine(st.msg),
  ], [
    st.id ? btn('Delete', async () => { await call('workspace:delete', st.id); S.edit = null; render(); }, 'danger', 'ws-delete') : null,
    h('span', { class: 'grow' }),
    btn('Cancel', () => { S.edit = null; render(); }, '', 'cancel'),
    btn('Save workspace', save, 'primary', 'ws-save'),
  ]);
}

VIEWS.workspaces = {
  live: true,
  busy: () => !!S.edit,
  init: () => ({ edit: params.add ? wsEditState(null) : null, msg: null }),
  render() {
    if (S.edit) return workspaceForm();
    const list = ctx.workspaces.slice().sort((a, b) => a.name.localeCompare(b.name));
    return card('Study workspaces', ctx.activeSession ? `In session: ${ctx.activeSession.name}` : null, [
      list.length ? list.map(ws => {
        const ho = ctx.handovers[ws.id];
        return h('div', { class: 'item', 'data-t': 'workspace', 'data-id': ws.id },
          h('div', { class: 't' }, ws.name),
          h('div', { class: 'ws-items' }, ws.items.length ? ws.items.map(i => linkIcon(i) + ' ' + (i.label || linkLabel(i))).join('   ') : 'No items yet'),
          ws.spotify ? h('div', { class: 'ws-items' }, '\u{1F3B5} Spotify ' + ws.spotify.type + (ws.spotify.autoplay ? ' \u00b7 plays automatically' : ' \u00b7 ready to play')) : null,
          ho ? h('div', { class: 'handover' }, h('div', { class: 'k' }, 'NEXT TIME, START HERE'), ho.text) : null,
          h('div', { class: 'acts' },
            btn('\u25B6 Open', async () => { const r = await call('workspace:launch', ws.id); if (!r.ok) { S.msg = { ok: false, text: r.error }; render(); } }, 'sm primary', 'ws-launch'),
            btn('Edit', () => { S.edit = wsEditState(ws); render(); }, 'sm', 'ws-edit')));
      }) : h('div', { class: 'empty' }, 'No workspaces yet. A workspace opens all your apps, files, folders and websites for a task in one click.'),
      msgLine(S.msg),
    ], [btn('+ New workspace', () => { S.edit = wsEditState(null); render(); }, 'primary', 'ws-new')]);
  },
};

// ---------- workspace launched (passive)
VIEWS.launched = {
  init: () => ({ music: null }),
  render() {
    const p = params;
    const okCount = p.results.filter(r => r.ok).length;
    const music = S.music || p.music;
    return card(`Opened \u201c${p.name}\u201d`, p.results.length ? `${okCount}/${p.results.length} opened` : null, [
      p.handover ? h('div', { class: 'handover', 'data-t': 'handover-shown' },
        h('div', { class: 'k' }, `NEXT TIME, START HERE \u00b7 saved ${T.fmtFull(p.handover.at)}`), p.handover.text) : null,
      p.results.map(r => h('div', { class: 'result' + (r.ok ? '' : ' bad'), 'data-t': 'launch-result' },
        h('span', { class: 'i' }, r.ok ? '\u2713' : '\u2717'), h('span', null, r.label + (r.ok ? '' : ' \u2014 ' + r.message)))),
      music ? h('div', { class: 'msg ' + (music.ok ? 'ok' : 'err'), 'data-t': 'music-status' }, '\u{1F3B5} ' + music.message) : null,
      music && (music.state === 'ready' || !music.ok) ? h('div', { class: 'acts', style: 'display:flex;gap:6px;margin-top:6px' },
        music.state === 'ready' ? btn('\u25B6 Play playlist', async () => {
          const r = await call('spotify:play-workspace', p.workspaceId);
          const v = r.ok ? r.value : { ok: false, message: r.error };
          S.music = v && v.ok ? { ok: true, state: 'playing', message: v.message || 'Playing in Spotify.' } : { ok: false, state: 'failed', message: (v && v.message) || 'Couldn\u2019t start playback.', url: music.url, uri: music.uri };
          render();
        }, 'sm primary', 'play-playlist') : null,
        btn('Open in Spotify', () => call('spotify:open', music.uri || music.url), 'sm', 'open-in-spotify')) : null,
    ], [btn('Finish session\u2026', () => { call('panel:open', { view: 'handover' }); window.api.close(); }, '', 'finish'), btn('OK', () => window.api.close(), 'primary', 'ok')]);
  },
};

// ---------- 4b. Finish session -> "Next time, start here"
VIEWS.handover = {
  busy: () => true,
  init: () => ({ text: '', msg: null }),
  render() {
    const s = ctx.activeSession;
    if (!s) return card('No study session running', null, [h('div', { class: 'empty' }, 'Open a workspace to start a session.')]);
    const prevNote = ctx.handovers[s.workspaceId];
    const mins = Math.round((T.now() - s.startedAt) / 60000);
    async function finish(withNote) {
      const r = await call('session:finish', withNote ? S.text : '');
      if (!r.ok) { S.msg = { ok: false, text: r.error }; return render(); }
      S.msg = { ok: true, text: withNote && S.text.trim() ? 'Saved \u2713 You\u2019ll see it next time you open this workspace.' : 'Session finished.' };
      render();
      setTimeout(() => window.api.close(), 1000);
    }
    return card(`Finish \u201c${s.name}\u201d`, `${mins} min${s.focusMinutes ? ` \u00b7 ${s.focusMinutes} min focused` : ''}`, [
      h('label', { class: 'f', for: 'ho' }, 'Next time, start here:'),
      h('input', { type: 'text', id: 'ho', class: 'note-input', 'data-t': 'handover-text', value: S.text, placeholder: prevNote ? prevNote.text : 'e.g. fix the failing return-book test, then write the report intro',
        oninput: e => { S.text = e.target.value; }, onkeydown: e => { if (e.key === 'Enter') finish(true); } }),
      h('div', { class: 'hint' }, 'Press Enter to save. One line is enough.'),
      msgLine(S.msg),
    ], [btn('Finish without a note', () => finish(false), '', 'finish-skip'), btn('Save & finish', () => finish(true), 'primary', 'handover-save')]);
  },
  after() { const i = document.getElementById('ho'); if (i) i.focus(); },
};

// ---------- 4. Quick note (global shortcut)
VIEWS.note = {
  busy: () => true,
  init() {
    const s = ctx.activeSession;
    return { text: '', tag: s ? s.name : (VIEWS.note.lastTag || ''), msg: null };
  },
  render() {
    async function save() {
      if (!S.text.trim()) { window.api.close(); return; }
      const r = await call('note:save', { text: S.text, tag: S.tag });
      if (!r.ok) { S.msg = { ok: false, text: r.error }; return render(); }
      VIEWS.note.lastTag = S.tag;
      S.msg = { ok: true, text: 'Saved \u2713' };
      S.text = '';
      render();
      setTimeout(() => window.api.close(), 450);
    }
    const key = e => { if (e.key === 'Enter') { e.preventDefault(); save(); } };
    return card('Quick note', ctx.settings.hotkeyOk ? (ctx.settings.noteHotkey || '').replace('CommandOrControl', ctx.platform === 'darwin' ? 'Cmd' : 'Ctrl') : null, [
      h('input', { type: 'text', id: 'nt', class: 'note-input', 'data-t': 'note-text', value: S.text, placeholder: 'Type a note and press Enter\u2026', oninput: e => { S.text = e.target.value; }, onkeydown: key }),
      h('div', { class: 'row', style: 'margin-top:7px' },
        h('span', { class: 'hint', style: 'margin:0;white-space:nowrap' }, 'Tag'),
        h('input', { type: 'text', list: 'tags', 'data-t': 'note-tag', value: S.tag, placeholder: 'module or workspace (optional)', oninput: e => { S.tag = e.target.value; }, onkeydown: key }),
        h('datalist', { id: 'tags' }, ctx.tags.map(t => h('option', { value: t })))),
      S.msg ? msgLine(S.msg) : h('div', { class: 'hint' }, 'Enter saves \u00b7 Esc closes \u00b7 Tab to change the tag'),
    ]);
  },
  after() { const i = document.getElementById('nt'); if (i) { i.focus(); } },
};
window.addEventListener('focus', () => { if (VIEW === 'note') { const i = document.getElementById('nt'); if (i) i.focus(); } });

// ---------- notes list (search / filter / export)
VIEWS.notes = {
  live: true,
  init: () => ({ q: '', tag: '', msg: null }),
  render() {
    const q = S.q.trim().toLowerCase();
    const tags = [...new Set(ctx.notes.map(n => n.tag).filter(Boolean))].sort();
    const list = ctx.notes.filter(n => (!S.tag || n.tag === S.tag) && (!q || n.text.toLowerCase().includes(q) || (n.tag || '').toLowerCase().includes(q)))
      .sort((a, b) => b.createdAt - a.createdAt);
    const search = h('input', { type: 'text', value: S.q, placeholder: 'Search notes\u2026', 'data-t': 'notes-search',
      oninput: e => { S.q = e.target.value; const pos = e.target.selectionStart; render(); const i = document.querySelector('[data-t=notes-search]'); i.focus(); i.setSelectionRange(pos, pos); } });
    return card('Notes', `${ctx.notes.length}`, [
      h('div', { class: 'row' }, search,
        h('select', { style: 'max-width:150px', 'data-t': 'notes-tag', onchange: e => { S.tag = e.target.value; render(); } },
          h('option', { value: '' }, 'All tags'), tags.map(t => h('option', { value: t, selected: S.tag === t ? true : null }, t)))),
      h('div', { style: 'margin-top:8px' }, list.length ? list.map(n => h('div', { class: 'compact', 'data-t': 'note' },
        h('span', { class: 'd' }, `${T.fmtDate(n.createdAt)} ${T.fmtTime(n.createdAt)}`),
        h('span', { class: 't', style: 'font-weight:400' }, n.tag ? h('span', { class: 'tag', text: n.tag }) : null, n.text),
        btn('\u00d7', () => call('note:delete', n.id), 'sm', 'note-delete', { title: 'Delete note', 'aria-label': 'Delete note' })))
        : h('div', { class: 'empty' }, ctx.notes.length ? 'No notes match.' : `No notes yet. Press ${(ctx.settings.noteHotkey || '').replace('CommandOrControl', 'Ctrl')} anywhere to jot one down.`)),
      msgLine(S.msg),
    ], [btn('Export as Markdown\u2026', async () => { const r = await call('notes:export', { tag: S.tag }); if (r.ok && r.value) { S.msg = { ok: true, text: 'Exported to ' + r.value }; render(); } }, '', 'notes-export')]);
  },
};

// ---------- 5. Music: what's playing in the Spotify app on this computer (no login needed)
VIEWS.music = {
  init: () => ({ np: null, msg: null, loading: true }),
  render() {
    const np = S.np;
    const ok = np && np.ok;
    const running = ok && np.running;
    const active = ok && np.active;
    const playing = active && np.playing;
    const ctl = async action => {
      const r = await call('media:control', action);
      const v = r.ok ? r.value : { ok: false, message: r.error };
      S.msg = v.ok ? null : { ok: false, text: v.message };
      setTimeout(pollMusic, 350);
      render();
    };
    const share = async () => {
      const r = await call('media:share');
      S.msg = r.ok && r.value ? { ok: true, text: 'Copied ✓ Paste it anywhere to share what you’re listening to.' } : { ok: false, text: 'Play something in Spotify first.' };
      render();
    };
    let title, sub;
    if (S.loading) { title = 'Checking Spotify…'; sub = ''; }
    else if (!ok) { title = 'Can’t see what’s playing'; sub = np ? np.message : ''; }
    else if (!running) { title = 'Spotify isn’t open'; sub = 'Open the Spotify app and play something.'; }
    else if (!active) { title = 'Nothing playing right now'; sub = 'Start something in Spotify.'; }
    else { title = np.title; sub = np.artist + (np.album ? ' · ' + np.album : ''); }
    return card('Music', active ? (playing ? '▶ Playing in Spotify' : '⏸ Paused') : 'Spotify app', [
      h('div', { class: 'np', 'data-t': 'now-playing' },
        h('div', { class: 'art' }, '\u{1F3B5}'),
        h('div', null,
          h('div', { class: 't', 'data-t': 'track' }, title),
          h('div', { class: 'a', 'data-t': 'artist' }, sub))),
      h('div', { class: 'ctl' },
        btn('⏮', () => ctl('previous'), '', 'prev', { title: 'Previous', 'aria-label': 'Previous', disabled: active && np.canPrev ? null : true }),
        btn(playing ? '⏸' : '▶', () => ctl('toggle'), 'primary play', 'playpause', { title: playing ? 'Pause' : 'Play', 'aria-label': playing ? 'Pause' : 'Play', disabled: active ? null : true }),
        btn('⏭', () => ctl('next'), '', 'next', { title: 'Next', 'aria-label': 'Next', disabled: active && np.canNext ? null : true })),
      S.msg ? msgLine(S.msg) : null,
    ], [
      h('span', { class: 'grow' }, 'No login needed'),
      btn('\u{1F517} Share', share, '', 'share', { disabled: active ? null : true, title: 'Copy what you’re listening to' }),
      btn(running ? 'Open Spotify' : 'Open Spotify', () => call('spotify:open', null), '', 'open-in-spotify'),
    ]);
  },
  after() {
    if (!VIEWS.music.timer) { pollMusic(); VIEWS.music.timer = setInterval(pollMusic, 2500); }
  },
};
let musicBusy = false;
async function pollMusic() {
  if (VIEW !== 'music' || musicBusy) return;
  musicBusy = true;
  const r = await call('media:state');
  musicBusy = false;
  const next = r.ok ? r.value : { ok: false, message: r.error };
  const changed = JSON.stringify(next) !== JSON.stringify(S.np);
  S.np = next;
  if (changed || S.loading) { S.loading = false; render(); }
}

// ---------- Settings
VIEWS.settings = {
  live: true,
  busy: () => S.editing,
  init: () => ({ clientId: ctx.settings.spotifyClientId || '', capture: false, msg: null, spMsg: null, editing: false }),
  render() {
    const st = S, s = ctx.settings, sp = ctx.spotify;
    const setting = async (key, value, okText) => {
      const r = await call('settings:set', { key, value });
      st.msg = r.ok ? { ok: true, text: okText || 'Saved \u2713' } : { ok: false, text: r.error };
      st.editing = false;
      render();
    };
    const hotkeyBox = h('input', {
      type: 'text', readonly: true, 'data-t': 'hotkey', value: st.capture ? 'Press the new shortcut\u2026' : (s.noteHotkey || '').replace('CommandOrControl', ctx.platform === 'darwin' ? 'Cmd' : 'Ctrl'),
      onkeydown: e => {
        if (!st.capture) return;
        e.preventDefault();
        if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
        if (e.key === 'Escape') { st.capture = false; st.editing = false; return render(); }
        const mods = [];
        if (e.ctrlKey || e.metaKey) mods.push('CommandOrControl');
        if (e.altKey) mods.push('Alt');
        if (e.shiftKey) mods.push('Shift');
        const key = e.code.startsWith('Key') ? e.code.slice(3) : e.code.startsWith('Digit') ? e.code.slice(5) : e.key.length === 1 ? e.key.toUpperCase() : e.key;
        if (!mods.length || mods.length === 1 && mods[0] === 'Shift') { st.msg = { ok: false, text: 'Use Ctrl and/or Alt with a key, e.g. Ctrl+Alt+N.' }; return render(); }
        st.capture = false;
        setting('noteHotkey', [...mods, key].join('+'), 'Shortcut changed \u2713');
      },
    });
    const steps = [
      'Go to developer.spotify.com/dashboard and log in (the account that owns the app needs Spotify Premium).',
      'Click \u201cCreate app\u201d. Any name and description, e.g. \u201cTabby\u201d.',
      'In Redirect URIs, add exactly the address below, then Save.',
      'Tick \u201cWeb API\u201d if asked which APIs you\u2019ll use, accept the terms and save.',
      'Open the app\u2019s Settings, copy its Client ID and paste it below. (Never paste the Client Secret: Tabby doesn\u2019t need it.)',
      'In \u201cUser Management\u201d add the Spotify account(s) that will use Tabby (up to 5 in development mode).',
    ];
    return card('Settings', null, [
      h('div', { class: 'section', style: 'margin-top:2px' }, '\u{1F3B5} Spotify'),
      h('div', { 'data-t': 'spotify-local' }, '✓ Works automatically: Tabby shows what’s playing in the Spotify app on this computer and can play, pause, skip and share it. No login or setup needed (Free or Premium).'),
      h('details', { 'data-t': 'spotify-advanced', open: st.advOpen ? true : null, style: 'margin-top:8px', ontoggle: e => { st.advOpen = e.target.open; fit(); } },
        h('summary', { style: 'cursor:pointer;font-weight:600', 'data-t': 'spotify-advanced-toggle' }, 'Optional: auto-play workspace playlists'),
        h('div', { class: 'hint' }, 'Only needed if you want a workspace to start its playlist by itself. Without it, Tabby opens the playlist in Spotify and you press Play. It needs a Spotify developer app (its owner needs Premium).'),
        h('div', { 'data-t': 'spotify-status', style: 'margin-top:6px' }, sp.connected ? '✓ Auto-play connected' : 'Auto-play not set up'),
        h('label', { class: 'f' }, 'Client ID (from your Spotify developer app)'),
        h('div', { class: 'row' },
          h('input', { type: 'text', value: st.clientId, 'data-t': 'client-id', placeholder: '32-character Client ID', onfocus: () => { st.editing = true; }, oninput: e => { st.clientId = e.target.value.trim(); } }),
          btn('Save', () => setting('spotifyClientId', st.clientId, 'Client ID saved ✓'), 'sm', 'client-id-save')),
        h('label', { class: 'f' }, 'Redirect URI to add in the Spotify dashboard'),
        h('div', { class: 'row' }, h('div', { class: 'code grow', 'data-t': 'redirect-uri' }, sp.redirectUri),
          btn('Copy', async () => { await call('clipboard:write', sp.redirectUri); st.spMsg = { ok: true, text: 'Copied ✓' }; render(); }, 'sm', 'copy-redirect')),
        h('div', { class: 'acts', style: 'display:flex;gap:6px;margin-top:8px' },
          sp.connected
            ? btn('Disconnect', async () => { st.editing = false; const r = await call('spotify:disconnect'); st.spMsg = r.ok ? { ok: true, text: 'Disconnected. The saved Spotify sign-in was removed from this computer.' } : { ok: false, text: r.error }; render(); }, 'danger', 'disconnect')
            : btn('Connect for auto-play', async () => {
              st.editing = false;
              if (st.clientId !== (s.spotifyClientId || '')) await call('settings:set', { key: 'spotifyClientId', value: st.clientId });
              st.spMsg = { ok: true, text: 'Finish signing in in your browser…' }; render();
              const r = await call('spotify:connect');
              st.spMsg = r.ok ? { ok: true, text: 'Connected ✓' } : { ok: false, text: r.error }; render();
            }, 'primary', 'connect')),
        msgLine(st.spMsg),
        h('ol', { class: 'steps' }, steps.map(t => h('li', null, t)))),

      h('div', { class: 'section' }, '\u270F\uFE0F Quick note shortcut'),
      h('div', { class: 'row' }, hotkeyBox,
        btn(st.capture ? 'Cancel' : 'Change', () => { st.capture = !st.capture; st.editing = st.capture; render(); if (st.capture) document.querySelector('[data-t=hotkey]').focus(); }, 'sm', 'hotkey-change')),
      !s.hotkeyOk ? h('div', { class: 'msg err' }, 'This shortcut couldn\u2019t be registered (another app may use it). Choose another.') : null,

      h('div', { class: 'section' }, '\u23F1 Focus timer'),
      h('div', { class: 'row' },
        h('span', { class: 'hint', style: 'margin:0' }, 'Focus'),
        h('input', { type: 'number', min: 5, max: 180, value: s.focusMinutes, 'data-t': 'focus-min', style: 'width:70px', onfocus: () => { st.editing = true; }, onchange: e => setting('focusMinutes', +e.target.value) }),
        h('span', { class: 'hint', style: 'margin:0' }, 'min \u00b7 Break'),
        h('input', { type: 'number', min: 1, max: 60, value: s.breakMinutes, 'data-t': 'break-min', style: 'width:70px', onfocus: () => { st.editing = true; }, onchange: e => setting('breakMinutes', +e.target.value) }),
        h('span', { class: 'hint', style: 'margin:0' }, 'min')),

      h('div', { class: 'section' }, '\u{1F4BE} Startup & data'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: s.briefingAtStart, onchange: e => setting('briefingAtStart', e.target.checked) }), 'Show today\u2019s briefing when Tabby starts'),
      h('div', { class: 'hint' }, 'Everything is saved on this computer only.'),
      msgLine(st.msg),
    ], [btn('Back up my data\u2026', async () => { const r = await call('backup:export'); if (r.ok && r.value) { st.msg = { ok: true, text: 'Backed up to ' + r.value }; render(); } }, '', 'backup'), btn('Done', () => window.api.close(), 'primary', 'done')]);
  },
};

// ---------- Focus timer (passive)
VIEWS.focus = {
  live: true,
  render() {
    const f = ctx.focus;
    if (!f) {
      return card('Focus timer', `${ctx.focusToday} min today`, [h('div', { class: 'empty', style: 'text-align:center' }, 'Break over. Ready for another round?')],
        [btn('Not now', () => window.api.close()), btn(`Start ${ctx.settings.focusMinutes}-min focus`, () => call('focus:start', ctx.settings.focusMinutes), 'primary', 'focus-start')]);
    }
    const left = h('div', { class: 'timer', 'data-t': 'timer' });
    const upd = () => { const s = Math.max(0, Math.round((f.endsAt - T.now()) / 1000)); left.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
    upd();
    clearInterval(VIEWS.focus.timer);
    VIEWS.focus.timer = setInterval(upd, 1000);
    return card(f.phase === 'focus' ? '\u{1F3AF} Focus' : '\u2615 Break', `ends ${T.fmtTime(f.endsAt)}`, [
      left,
      h('div', { class: 'hint', style: 'text-align:center' }, f.phase === 'focus' ? 'Tabby will keep quiet until the break.' : `Stretch with Tabby. ${ctx.focusToday} min focused today.`),
    ], [btn('Stop', () => call('focus:stop'), '', 'focus-stop'), btn('Hide', () => window.api.close(), 'primary')]);
  },
};

// ---------- Today briefing (passive)
VIEWS.today = {
  live: true,
  render() {
    const now = T.now();
    const open = ctx.deadlines.filter(d => !d.done).sort((a, b) => a.due - b.due);
    const overdue = open.filter(d => d.due < now);
    const week = open.filter(d => d.due >= now && d.due - now < 7 * 86400000);
    const todayRem = ctx.reminders.filter(r => r.status === 'pending' && T.dayDiff(fireTime(r), now) === 0).sort((a, b) => fireTime(a) - fireTime(b));
    if (params.auto && !VIEWS.today.closer) VIEWS.today.closer = setTimeout(() => window.api.close(), 20000);
    return card('Today', T.fmtFull(now).slice(0, 14), [
      overdue.length ? h('div', { class: 'msg err', style: 'margin-top:0' }, `\u26A0 ${overdue.length} overdue: ${overdue.slice(0, 2).map(d => d.title).join(', ')}${overdue.length > 2 ? '\u2026' : ''}`) : null,
      h('div', { class: 'section' }, 'Due in the next 7 days'),
      week.length ? week.slice(0, 3).map(d => { const dt = dueText(d.due); return h('div', { class: 'compact' }, h('span', { class: 't' }, d.title), h('span', { class: 'd' }, dt.text)); })
        : h('div', { class: 'empty' }, 'Nothing due this week.'),
      h('div', { class: 'section' }, 'Reminders today'),
      todayRem.length ? todayRem.map(r => h('div', { class: 'compact' }, h('span', { class: 't' }, r.title), h('span', { class: 'd' }, T.fmtTime(fireTime(r)))))
        : h('div', { class: 'empty' }, 'None.'),
      ctx.focusToday ? h('div', { class: 'hint' }, `\u{1F3AF} ${ctx.focusToday} min focused today.`) : null,
    ], [btn('What\u2019s due next?', () => { call('panel:open', { view: 'deadlines' }); window.api.close(); }, 'primary', 'open-deadlines'), btn('Close', () => window.api.close())]);
  },
};
