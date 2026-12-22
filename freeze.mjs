// Off-season switch. Runs first in the workflow and decides whether the weekly job should run at all.
// freeze.json is written by generate.mjs once the league champion is decided: {"since": "...", "resume": "2027-09-06T04:00:00Z"}.
// The job keeps running for 7 days after that, then stays off until the resume date. A manual run always works.
import fs from 'node:fs';
const F = 'freeze.json';
let d = {}; try { d = JSON.parse(fs.readFileSync(F, 'utf8')); } catch {}
const now = Date.now(), out = process.env.GITHUB_OUTPUT;
let frozen = false;
// The daily job has two schedule entries (one for summer time, one for winter time) so they land at the same Eastern clock time all year.
// Only the entry that is really the right hour in New York runs: Wednesday 7:30 am (done by about 8:30), Sunday 12 pm.
const sched = (process.env.SCHEDULE || '').trim(), want = /\* \* 3$/.test(sched) ? 'wed' : /\* \* 0$/.test(sched) ? 12 : /^15 (10|11) \* \* \*$/.test(sched) ? 'win' : /^15 (16|17) \* \* \*$/.test(sched) ? 'noon' : null;
if (want != null) {
  const t = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: 'numeric', hour12: false, timeZone: 'America/New_York' }).formatToParts(new Date());
  const h = Number(t.find(x => x.type === 'hour').value) % 24, mins = h * 60 + Number(t.find(x => x.type === 'minute').value);
  const ok = want === 'wed' ? mins >= 7 * 60 && mins <= 8 * 60 + 15 : want === 'win' ? h >= 5 && h <= 8 : want === 'noon' ? h >= 12 && h <= 13 : h === want; // Winners and Losers: any start from 5 to 8:59 am Eastern counts, so a late GitHub start still runs (the job skips games it already wrote about). // Wednesday: 7:00 to 8:15 Eastern, so the 7:30 am entry runs even if GitHub starts it a little late (the other entry lands at 6:30 or 8:30 and is skipped)
  if (!ok) { frozen = true; console.log(`It is ${h}:xx Eastern, so this schedule entry is skipped.`); }
}
// The April 12th draw and April 13th draft posts run even during the off-season freeze.
const draftRun = /^(0 0 13 4|40 13 13 4|40 13 1-7 9|5 10 31 8|5 10 1-6 9|5 10 1-7 9) \*$/.test(sched); // April 12 draw, April 13 posts, the Draft Day post (draft morning), the Draft Recap and the Season Projection (the script itself only acts on the right day)
if (draftRun) console.log('Draft reveal run: the off-season freeze does not apply.');
if (!frozen && !draftRun && d && d.since && d.resume) {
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
