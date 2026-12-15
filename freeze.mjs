// Off-season switch. Runs first in the workflow and decides whether the weekly job should run at all.
// freeze.json is written by generate.mjs once the league champion is decided: {"since": "...", "resume": "2027-09-06T04:00:00Z"}.
// The job keeps running for 7 days after that, then stays off until the resume date. A manual run always works.
import fs from 'node:fs';
const F = 'freeze.json';
let d = {}; try { d = JSON.parse(fs.readFileSync(F, 'utf8')); } catch {}
const now = Date.now(), out = process.env.GITHUB_OUTPUT;
let frozen = false;
// The Sunday job has two schedule entries (16:15 and 17:15 UTC) so it hits 12:15 pm Eastern all year. Only the one that is really 12 pm Eastern runs.
if (/\* \* 0$/.test((process.env.SCHEDULE || '').trim())) {
  const h = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: 'America/New_York' }).format(new Date())) % 24;
  if (h !== 12) { frozen = true; console.log(`It is ${h}:xx Eastern, not 12 pm, so this Sunday entry is skipped.`); }
}
if (!frozen && d && d.since && d.resume) {
  const start = Date.parse(d.since) + 7 * 864e5, resume = Date.parse(d.resume);
  if (now >= resume) { d = {}; fs.writeFileSync(F, '{}\n'); console.log('Off-season is over: weekly runs are back on.'); }
  else if (now >= start) {
    if (process.env.GITHUB_EVENT_NAME === 'workflow_dispatch') console.log('Manual run: ignoring the off-season freeze.');
    else {
      frozen = true; console.log('Off-season freeze is on until ' + d.resume + '. Nothing to do.');
      // GitHub switches scheduled workflows off after 60 days without repo activity, so touch the file about monthly
      if (now - Date.parse(d.checked || d.since) > 30 * 864e5) { d.checked = new Date().toISOString(); fs.writeFileSync(F, JSON.stringify(d, null, 1) + '\n'); }
    }
  }
}
if (out) fs.appendFileSync(out, `frozen=${frozen}\n`);
console.log('frozen=' + frozen);
