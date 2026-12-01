'use strict';
// OS notifications for reminders. On Windows: a toast with Open / Snooze / Done buttons.
// Button clicks come back through Notification.handleActivation, which also works after the app
// was restarted (toasts stay in the Action Center), so the reminder id travels in the button itself.

const { Notification } = require('electron');
const T = require('./shared/time');

const xmlEsc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

function reminderToastXml(r) {
  const args = a => xmlEsc(new URLSearchParams({ action: a, id: r.id }).toString());
  const when = `Due ${T.fmtFull(r.due)}${r.snoozedUntil ? ' (snoozed)' : ''}`;
  const linkLine = r.link ? `<text>${xmlEsc(r.link.target)}</text>` : '';
  return `<toast launch="${args('show')}" activationType="foreground" scenario="reminder">
  <visual>
    <binding template="ToastGeneric">
      <text>${xmlEsc(r.title)}</text>
      <text>${xmlEsc(when)}</text>
      ${linkLine}
    </binding>
  </visual>
  <actions>
    ${r.link ? `<action content="Open" arguments="${args('open')}" activationType="foreground"/>` : ''}
    <action content="Snooze 10 min" arguments="${args('snooze')}" activationType="foreground"/>
    <action content="Done" arguments="${args('done')}" activationType="foreground"/>
  </actions>
</toast>`;
}

class Notifier {
  constructor({ onAction, test, log }) {
    this.onAction = onAction;
    this.test = test;
    this.log = log || (() => {});
    this.sent = [];        // test mode: what would have been shown
    this.alive = new Set(); // keep notification objects referenced until they close
  }

  init() {
    if (process.platform === 'win32' && Notification.handleActivation) {
      Notification.handleActivation(d => this.handleActivation(d));
    }
  }

  // details.arguments is the raw "action=snooze&id=..." string from the clicked button / toast body
  handleActivation(d) {
    if (!d) return;
    const q = new URLSearchParams(d.arguments || '');
    const id = q.get('id');
    if (!id) return;
    this.onAction(id, q.get('action') || 'show');
  }

  reminder(r) {
    const xml = reminderToastXml(r);
    if (this.test) { this.sent.push({ kind: 'reminder', id: r.id, title: r.title, xml }); return; }
    if (!Notification.isSupported()) return;
    let n;
    if (process.platform === 'win32') {
      n = new Notification({ toastXml: xml });
    } else {
      n = new Notification({
        title: r.title, body: `Due ${T.fmtFull(r.due)}`,
        actions: [{ type: 'button', text: 'Snooze 10 min' }, { type: 'button', text: 'Done' }],
        closeButtonText: 'Close',
      });
      n.on('action', (_e, index) => this.onAction(r.id, index === 0 ? 'snooze' : 'done'));
      n.on('click', () => this.onAction(r.id, r.link ? 'open' : 'show'));
    }
    this.keep(n);
    n.on('failed', (_e, err) => this.log('toast', err));
    n.show();
  }

  simple(title, body) {
    if (this.test) { this.sent.push({ kind: 'simple', title, body }); return; }
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, silent: false });
    this.keep(n);
    n.show();
  }

  keep(n) {
    this.alive.add(n);
    const drop = () => this.alive.delete(n);
    n.on('close', drop);
    setTimeout(drop, 10 * 60 * 1000);
  }
}

module.exports = { Notifier, reminderToastXml };
