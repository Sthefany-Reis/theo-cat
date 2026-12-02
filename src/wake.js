'use strict';
// Reminders while Theo is closed: Windows' Task Scheduler opens Theo at the next reminder's time
// (or as soon as the computer is on again, if it was off), and Theo delivers it. One task, for the
// current Windows user only, named "Theo reminder wake-up"; it is moved whenever the next reminder
// changes, and removed when there are none. Nothing leaves this computer.
const { spawn } = require('child_process');

const TASK = 'Theo reminder wake-up';
const ARG = '--reminder-wake';

const q = s => `'${String(s).replace(/'/g, "''")}'`;               // a PowerShell '…' string
const pad = n => String(n).padStart(2, '0');
// local time, the way Task Scheduler reads it: 2026-12-02T15:00:00
const local = at => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };

/** The PowerShell that sets the task to open `exe` at `at` (ms), or removes it when `at` is null. */
function script(at, exe) {
  if (!at) return `Unregister-ScheduledTask -TaskName ${q(TASK)} -Confirm:$false -ErrorAction SilentlyContinue`;
  return [
    `$a = New-ScheduledTaskAction -Execute ${q(exe)} -Argument ${q(ARG)}`,
    `$t = New-ScheduledTaskTrigger -Once -At ([datetime]${q(local(at))})`,
    // run late if the computer was off or asleep then; laptops on battery too
    `$s = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 0)`,
    `Register-ScheduledTask -TaskName ${q(TASK)} -Action $a -Trigger $t -Settings $s -Description ${q('Opens Theo for a reminder that is due. Theo changes or removes this himself.')} -Force | Out-Null`,
  ].join('\n');
}

function run(ps, log) {
  return new Promise(resolve => {
    const enc = Buffer.from(ps, 'utf16le').toString('base64');
    let err = '';
    let p;
    try {
      p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', enc], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (e) { log('wake', e.message); return resolve(false); }
    p.stderr.on('data', d => { err += d; });
    p.on('error', e => { log('wake', `couldn’t start PowerShell: ${e.message}`); resolve(false); });
    p.on('exit', code => { if (code) log('wake', `exited ${code}: ${err.trim().slice(0, 300)}`); resolve(!code); });
  });
}

/**
 * Keeps the task in step with the next reminder. `set(at)` is cheap to call often: it only runs
 * PowerShell when the time changes, one change at a time (the latest wins).
 */
function createWake({ exe, log = () => {}, saved = null, onSaved = () => {}, runner = run }) {
  let current = saved, want = saved, busy = false;
  async function pump() {
    if (busy) return;
    busy = true;
    while (want !== current) {
      const at = want;
      if (await runner(script(at, exe), log)) { current = at; onSaved(at); } else break;   // try again next change
    }
    busy = false;
  }
  return {
    set(at) { want = at || null; return pump(); },
    get scheduled() { return current; },
  };
}

module.exports = { createWake, script, ARG, TASK };
