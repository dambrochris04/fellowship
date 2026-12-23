// Writes this week's league stories into stories.json using the Claude API.
// Runs on GitHub Actions (see stories.yml). Needs: ANTHROPIC_API_KEY, optional MANAGER_NOTES.
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const MODEL = process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';
const API_URL = process.env.API_URL || 'https://api.anthropic.com/v1/messages';
const KEEP = 2000; // nothing is thrown away: every story from every season stays in stories.json // newest stories kept in stories.json

// which kinds of post this run writes: recap (Weekly Recap), previews (Rivalry Week, Playoffs, Toilet Bowl), pick (Gandalf's Pick). Matchup previews are switched off (decided Dec 23, 2026): only the recap and the pick are written unless KINDS lists previews.
let KIND = new Set(String(process.env.KINDS || 'recap,pick').split(/[ ,]+/).filter(Boolean));
let WRITE = []; // graphic posts that need a longer write-up
let RECAPPIC = null;
let RECAP_STORY = null; // this run's Weekly Recap, sent to Discord when a webhook is set
let PICK = null; // Gandalf's pick matchup from the page
let OVER = false; // true once the league champion is decided
let COMICS = []; // this week's picture ideas from the page
let PRED = null; // this week's pre-game win chances, saved to predictions.json so the History tab can grade them
let INJ = null; // the injured starters right now, saved to injuries.json (Wednesday and Sunday runs)
let SNAP = null; // today's Toilet Bowl odds, saved to snapshots.json so the page can show the change
// 1. Get the brief from the live site (same text as the "Copy story brief" button)
async function getBrief() {
  if (process.env.BRIEF_FILE) return fs.readFileSync(process.env.BRIEF_FILE, 'utf8');
  const html = fs.readFileSync('index.html');
  const srv = http.createServer((q, r) => { const js = /^\/(stories|snapshots|predictions|injuries|posters|writeups|draft-order|draftposts|draftextra|matchup-notes|winners)\.json/.test(q.url); r.setHeader('Content-Type', js ? 'application/json' : 'text/html'); r.end(js ? '[]' : html); });
  await new Promise(ok => srv.listen(0, ok));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`http://localhost:${srv.address().port}/`);
    await page.waitForFunction(() => typeof storyBrief === 'function' && typeof SEASON_RESULTS !== 'undefined' && SEASON_RESULTS[SEASON] && liveWeek > 0, null, { timeout: 120000 });
    await page.waitForTimeout(3000);
    try { await page.evaluate(async () => { if (typeof loadPlayers === 'function') await loadPlayers(); if (typeof loadProj === 'function') await loadProj(); }); } catch {} // player names, injury statuses and weekly projections
    try { RECAPPIC = await page.evaluate(() => (typeof recapBrief === 'function' ? recapBrief() : null)); } catch {}
    try { PICK = await page.evaluate(() => (typeof pickBrief === 'function' ? pickBrief() : null)); } catch {}
    try { OVER = await page.evaluate(() => { const r = SEASON_RESULTS[SEASON]; return !!(r && r.champion != null); }); } catch {}
    try { WRITE = await page.evaluate(() => (typeof writeupBriefs === 'function' ? writeupBriefs() : [])); } catch {}
    try { COMICS = await page.evaluate(() => (typeof comicBriefs === 'function' ? comicBriefs() : [])); } catch {}
    try { SNAP = await page.evaluate(() => (typeof snapshotData === 'function' ? snapshotData() : null)); } catch {}
    try { PRED = await page.evaluate(() => (typeof predictionData === 'function' ? predictionData() : null)); } catch {}
    try { INJ = await page.evaluate(() => (typeof injurySnapshot === 'function' ? injurySnapshot() : null)); } catch {}
    return await page.evaluate(() => storyBrief());
  } finally { await browser.close(); srv.close(); }
}

// 2. Ask Claude
const SYSTEM = `You write the weekly stories for a fantasy football league called "The Return of the Fellowship" (Lord of the Rings theme). You are a funny, opinionated league columnist with a conversational voice.

Rules:
- Return ONLY a JSON array, no commentary, no code fences.
- Each item: {"key":"short-unique-slug","tag":"Playoffs|Toilet Bowl|Rivalry Week","head":"headline","managers":["Name","Name"],"body":"paragraph one\\n\\nparagraph two"}. Also include "gist": ONE sentence (max 35 words) summarizing the story, including any prediction it made, so future stories can refer back to it. If the brief says THE SEASON IS OVER, ALSO write one extra story with tag "Season Recap" (head like "The 2026 season in review" with the real year, and "managers" set to the champion and runner-up) that looks back at the whole season: the champion's path, the Toilet Bowl, the biggest storylines and any predictions that came true or flopped, using only the brief and the story memory; its "gist" for this one may be up to 150 words, rich in facts, because it is how the league remembers this season next year. Optional "replaces" for Stat Desk items, one of: tale-jump, tale-still, tale-unlucky, tale-sheltered.
- RIVALRY RECAP: when the user message says RIVALRY RECAP THIS RUN: yes and the brief has a RIVALRY RECORDS FINAL section, ALSO write one story with tag "Rivalry Recap" (about 350 words, headline starting "Rivalry Recap:") going over every rivalry: who won each game and the series, the prize, anyone who was swept (lost all three), the closest and most lopsided games. Funny and a little savage about fantasy results only. Use ONLY the facts in that section. Never joke about health, money struggles or family. "managers" = every manager named.
- PROJECTIONS: when the brief has a PROJECTED SCORES THIS WEEK section, it assumes every manager starts their best possible lineup, so managers' current lineups may look weaker. Use those numbers when you predict scores and winners, and say it is the best-lineup projection when it matters. Never describe a manager's current lineup as final.
- GANDALF'S PICK: when the user message says GANDALF PICK THIS RUN: yes and the brief has a GANDALF'S PICK OF THE WEEK MATCHUP section, ALSO write one story with tag "Gandalf's Pick" about exactly that matchup, written as if Gandalf himself were speaking, in the first person: a grave, warm, slightly archaic wizard's cadence, fond of long-road, firelight, shadow, mountain and pipe-weed imagery, who addresses the managers by name, hums and sighs, and delivers his verdicts like prophecy and his roasts like a patient old friend. He has watched ten thousand fantasy seasons and is very tired of everyone's lineup decisions. Use stately, rhythmic sentences and old-fashioned phrasing ("mark me", "I have seen", "it is no small thing"), never modern slang or emoji, and weave the real numbers into the prophecy. Never quote lines from the books or films, and write original wording only. AT LEAST 700 words (750 to 820), 7 to 9 paragraphs. The FIRST paragraph must announce the verdict in one plain sentence in the form "My pick: <exact manager name> will win", and the final paragraph must repeat it in the same plain way. Base the decision on the brief's numbers (projected totals, season averages, records, history, injuries or byes), say which numbers decided it, and never leave the pick ambiguous. Include a predicted final score, who will win and why, a hedge, a couple of funny bold predictions, the history between the two managers and the stats from that section, and what each side must do to win. Use ONLY the facts in the brief. "managers" = the two managers. Also include "pick": the exact name of the ONE manager Gandalf picks to win (it must be one of the two names in "managers"). Its headline is replaced automatically. If GANDALF PICK THIS RUN says no, do not write one.
- WEEKLY RECAP: when the user message says RECAP THIS RUN: yes and the brief has a LAST COMPLETED WEEK section, ALSO write one story with tag "Weekly Recap" that recaps that completed week (not the upcoming one): who beat whom and by how much, the high and low scores, how the standings moved, and any league records set, with a LOT of jokes: the narrator is dripping with sarcasm and absolutely savage here. The talk of the town is who got embarrassed, so roast the manager who lost by a lot and the manager who barely put up any points without mercy (name the exact margin or the sad point total and make a meal of it), plus bad lineup decisions, bench disasters and busted predictions, and give the winners sarcastic, backhanded praise. Think stand-up roast: short punchy sentences, ridiculous comparisons, running gags, a nickname or two, callbacks, and a killer last line in every paragraph. Keep it fun and quotable, the kind of thing the group chat screenshots. The roasting is about fantasy football performance only, so the sensitive-topics rule still holds. When it is true to the memory, include a callback to an earlier prediction. AT LEAST 620 words (650 to 700, never more than 720, so keep every paragraph tight). Cover EVERY matchup of that week, each in its own short paragraph with the real scores, the margin and a specific roast or backhanded compliment (the lineup mistake, the bench disaster, the player who flopped), then a short opening paragraph and a short closing paragraph about the standings. Spend the most words on the biggest blowout and the lowest score. Be vivid, specific and savage-funny, full of punchlines and running jokes, never generic or dry. Use ONLY the LAST COMPLETED WEEK section for the results. "managers" = the 2 to 4 managers it features most. Its headline is replaced automatically, so any head will do. If RECAP THIS RUN says no, do not write one.
- MATCHUP PREVIEWS: when the user message says PREVIEWS THIS RUN: yes and the brief says MATCHUP PREVIEW WEEK: yes, write one preview story for EVERY matchup listed under THIS WEEK'S MATCHUPS, with the tag shown for that matchup: "Playoffs" or "Toilet Bowl" in the playoffs, "Rivalry Week" in a rivalry week. If there are first-round byes, ALSO write one story about the bye teams (tag "Playoffs"). Each preview is AT LEAST 650 words (700 to 780), 6 to 8 paragraphs. Never write a "Matchup" or "Stat Desk" story or any other kind of story that is not described in these rules. If PREVIEWS THIS RUN says no, or the brief says to write no matchup previews, write none.
- Never write a "teacher's comment", "teacher's note" or any teacher remark in any story. If a story uses a report-card format, give grades only and keep the jokes in the normal text.
- Each story must meet the length given for its kind above, in conversational paragraphs. Every story must stay relevant to its own matchup or topic, with no filler. No section labels, no bullet lists, no bold. Tell a story: how each team got here (start of season, streaks, rank movement, close games, scoring trends), the head-to-head history, a pick with a hedge.
- If the brief has an INJURY AND LINEUP NEWS section, work in the injuries that actually matter to a matchup (a key starter listed Out, Doubtful or Questionable), using only what is listed there, phrased as listed (for example "listed as questionable"), never guessing who will play, and noting that statuses can change before kickoff. Skip minor ones.
- Use ONLY numbers and facts in the brief. Never invent scores, records, or events. Double-check every number you write.
- Use the private background notes only where it is funny and flows. Never list them, never repeat them word for word, no more than one or two per story, and do not use them in every story.
- Never joke about anything sensitive: health, money struggles, family problems. Teasing about fandom, smack talk, quirks and the league is fine. Keep it affectionate, except in the Weekly Recap, which can be savage about fantasy performance.
- WORDING RULE: "winning the Toilet Bowl" or being "the Toilet Bowl champion" means EARNING THE PUNISHMENT, which is bad. Never write it as an achievement or a good chance, and never say a manager has a "great chance to win the Toilet Bowl". Say "earn the punishment", "is headed for the clubs" or "is the favorite to lose the final". In the final, everyone tries to win the GAME; the one who loses it earns the punishment.
- Toilet Bowl: this is a losers bracket. Everyone in it is trying to WIN, because the manager who LOSES (scores less than their opponent) advances to the next round, and the one who loses both games takes the punishment (18 holes caddying for the champion). Nobody is trying to score low or lose on purpose, and never write it as if managers want a bad week. Write it as a fight to escape the punishment, where the 'favorite' is the manager more likely to lose and get stuck, which is a dubious honor. Hailey vs Chandler style: say who is more likely to be the loser and why.
- Vary sentence shapes and jokes across stories and avoid repeating phrases from the previous stories you are shown. Do not reuse headlines.
- "managers" must be first names exactly as they appear in the standings.`;

// The rivalry recap is written once a year: skip it if this season already has one
function rivalryDone(brief) {
  try { const season = (brief.match(/Season: (\d{4})/) || [])[1] || ''; return JSON.parse(fs.readFileSync('stories.json', 'utf8')).some(s => /^rivalry recap$/i.test(s.tag || '') && String(s.key || '').startsWith(`s${season}-`)); } catch { return false; }
}
async function ask(brief, extra = '') {
  const sample = fs.existsSync('style-sample.json') ? fs.readFileSync('style-sample.json', 'utf8') : '[]';
  // Memory: every story from every season is kept. This season: last week in full, older ones as a gist. Earlier seasons: the season recap plus gists.
  let prev = '(none yet)';
  try {
    const all = JSON.parse(fs.readFileSync('stories.json', 'utf8')), cw = Number((brief.match(/Current week: (\d+)/) || [])[1]) || 0, cs = (brief.match(/Season: (\d{4})/) || [])[1] || '';
    const info = s => { const m = String(s.key || '').match(/^(?:s(\d{4})-)?wk(\d+)-/); return { season: m ? (m[1] || process.env.LEGACY_SEASON || '2026') : '', week: m ? Number(m[2]) : 0 }; };
    const cur = all.filter(s => info(s).season === cs || !info(s).season), past = all.filter(s => info(s).season && info(s).season !== cs);
    const recent = cur.filter(s => info(s).week && info(s).week >= cw - 1), older = cur.filter(s => !recent.includes(s));
    const gist = s => s.gist || String(s.body).replace(/\s+/g, ' ').slice(0, 260);
    prev = `LAST WEEK'S STORIES IN FULL:\n` + (recent.map(s => `[week ${info(s).week || '?'}] ${s.head}\n${s.body}`).join('\n---\n') || '(none)') +
      `\n\nEARLIER STORIES THIS SEASON (headline and gist, including predictions that were made):\n` + (older.map(s => `[week ${info(s).week || '?'}] ${s.head}: ${gist(s)}`).join('\n') || '(none)');
    try { const w = JSON.parse(fs.readFileSync('winners.json', 'utf8')); if (Array.isArray(w) && w.length) prev += `\n\nPRIMETIME WINNERS AND LOSERS (earlier primetime and holiday games: who beat or missed Sleeper's projections; use for callbacks):\n` + w.slice(0, 40).map(x => `[${x.season} week ${x.week}] ${x.head}: ${x.gist || String(x.body).replace(/\s+/g, ' ').slice(0, 240)}`).join('\n'); } catch {}
    const seasons = Array.from(new Set(past.map(s => info(s).season))).sort().slice(-2);
    seasons.forEach(sn => { const ps = past.filter(s => info(s).season === sn); const rec = ps.filter(s => /recap/i.test(s.tag || ''));
      prev += `\n\nSEASON ${sn} IN REVIEW (from the stories written then):\n` + rec.map(s => `${s.head}: ${s.gist || s.body}`).join('\n') + '\n' + ps.filter(s => !rec.includes(s)).slice(0, 40).map(s => `[${sn} week ${info(s).week}] ${s.head}: ${gist(s)}`).join('\n'); });
  } catch {}
  const user = `${brief}\n\nRECAP THIS RUN: ${KIND.has('recap') ? 'yes' : 'no'}\nPREVIEWS THIS RUN: ${KIND.has('previews') ? 'yes' : 'no'}\nGANDALF PICK THIS RUN: ${KIND.has('pick') ? 'yes' : 'no'}\nRIVALRY RECAP THIS RUN: ${(KIND.has('recap') && /RIVALRY RECORDS FINAL/.test(brief) && !rivalryDone(brief)) ? 'yes' : 'no'}\nFORMAT VARIETY: tell the Weekly Recap this week as ${DEVICES[(Number((brief.match(/Current week: (\d+)/) || [])[1]) || 0) % DEVICES.length]}. It is only a framing device: every fact, score and name must stay true and the roasting rules still apply. Open Gandalf's Pick differently from the earlier picks in the story memory.\n\n---\nSTYLE EXAMPLES (match this voice and quality, but do not copy their jokes or sentences):\n${sample}\n\nSTORY MEMORY (everything published before. Do not repeat their jokes, phrasing or headlines. When an earlier story made a prediction or claim, check it against the results in the brief and refer back to it naturally, for example 'last week I said X', but only when it is true to the facts. Never invent something that is not in this memory or the brief):\n${prev}\n${extra}`;
  const call = (extra, max) => fetch(API_URL, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY || '', 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model: MODEL, max_tokens: max, system: SYSTEM, messages: [{ role: 'user', content: user }], ...extra }) });
  // First try with thinking switched off so the whole budget goes to the stories; if the API refuses that, give it a big budget instead.
  let r = await call({ thinking: { type: 'disabled' } }, 20000);
  if (r.status === 400) { console.log('thinking=disabled was refused (' + (await r.text()).slice(0, 200) + '), retrying with a larger budget'); r = await call({}, 48000); }
  if (!r.ok) throw new Error('API error ' + r.status + ' ' + (await r.text()).slice(0, 400));
  const j = await r.json();
  const text = (j.content || []).filter(c => c.type === 'text').map(c => c.text || '').join('');
  console.log(`reply: stop_reason=${j.stop_reason}, ${text.length} characters, usage=${JSON.stringify(j.usage || {})}`);
  if (!/\[[\s\S]*\]/.test(text)) console.log('REPLY STARTED WITH: ' + (text.slice(0, 700) || JSON.stringify(j).slice(0, 700)));
  return text;
}

// 3. Check the answer
export function parseStories(text, names) {
  const m = text.match(/\[[\s\S]*\]/); if (!m) throw new Error('no JSON array in reply');
  const a = JSON.parse(m[0]); if (!Array.isArray(a) || !a.length) throw new Error('empty array');
  const nm = new Set(names.map(x => x.toLowerCase()));
  a.forEach((s, i) => {
    if (!s.head || !s.body || typeof s.head !== 'string' || typeof s.body !== 'string') throw new Error('story ' + i + ' missing head/body');
    { const wc = s.body.trim().split(/\s+/).length, need = /^weekly recap/i.test(s.tag || '') ? 560 : /^gandalf/i.test(s.tag || '') ? 700 : /^(playoffs|toilet bowl|rivalry week)$/i.test(s.tag || '') ? 620 : 200; if (s.body.split(/\n\s*\n/).length < 2 || wc < need) throw new Error(`story ${i} (${s.tag || 'story'}) is ${wc} words, needs at least ${need}`); }
    if (!Array.isArray(s.managers) || !s.managers.length || s.managers.some(x => !nm.has(String(x).toLowerCase()))) throw new Error('story ' + i + ' has unknown managers');
    s.body = s.body.replace(/\*\*/g, '');
    if (s.pick != null) { const ok = (s.managers || []).find(x => String(x).toLowerCase() === String(s.pick).toLowerCase()); if (ok) s.pick = ok; else delete s.pick; }
  });
  return a;
}

// 4. Merge into stories.json
export function merge(old, fresh, week, now, season = '') {
  const pre = season ? `s${season}-wk${week}-` : `wk${week}-`;
  old = old.map(s => /^wk\d+-/.test(String(s.key || '')) ? { ...s, key: `s${process.env.LEGACY_SEASON || '2026'}-` + s.key } : s); // older keys had no season in them
  const isG = s => /^gandalf/i.test((s && s.tag) || ''), isPrev = s => /^(playoffs|toilet bowl|rivalry week)$/i.test((s && s.tag) || ''), freshPrev = fresh.some(isPrev);
  const freshRecap = fresh.some(f => /^weekly recap$/i.test(f.tag || '')), freshPick = fresh.some(isG), freshRiv = fresh.some(f => /^rivalry recap$/i.test(f.tag || ''));
  if (freshPick) old = old.map(s => isG(s) && !s.retired ? { ...s, retired: true } : s); // last week's pick comes off the Live tab
  const keep = old.filter(s => !String(s.key || '').startsWith(pre) || (!freshRecap && /^weekly recap$/i.test(s.tag || '')) || (!freshPick && isG(s)) || (!freshPrev && isPrev(s)) || (!freshRiv && /^rivalry recap$/i.test(s.tag || ''))); // a Sunday run keeps Wednesday's recap and pick
  const made = fresh.map((s, i) => ({ ...s, key: `${pre}${String(s.key || i).replace(/[^a-z0-9-]/gi, '-').toLowerCase().replace(/^(s\d+-)?wk\d+-/, '')}`, date: s._date || new Date(now - (i + 1) * 23 * 60000).toISOString() })).map(({ _date, ...x }) => x);
  return made.concat(keep).sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, KEEP);
}

// ---- Funny weekly picture (OpenAI image model). Optional: needs OPENAI_API_KEY. Uses the manager's photo (everyone agreed) so the cartoon looks like them. ----
const KINDS = ['lowest', 'highest', 'blowout', 'climber', 'lucky', 'unlucky'];

// Variety: every weekly picture gets a different art style, setting and camera angle (they change each week, and differ between the pictures of one week).
const STYLES = ['a rich oil painting with dramatic chiaroscuro lighting', 'bold comic-book inks with halftone dots and punchy colors', 'a soft hand-painted watercolor storybook', 'a glossy 3D animated-movie look with very expressive faces', 'a medieval illuminated manuscript with gold leaf and flat jewel colors', 'a woven heraldic tapestry with visible stitched texture', 'a retro 1980s fantasy paperback cover in airbrushed colors', 'a stop-motion clay-animation look with handmade textures', 'a woodcut print with a limited palette of bold colors', 'a cinematic movie-poster look with dramatic lighting', 'a loose pencil-and-ink sketch with colored washes', 'a stained-glass window with thick dark outlines and glowing colors'];
const SETTINGS = ['a misty river crossing at dawn', 'torch-lit stone mine halls', 'a snowy mountain pass in a blizzard', 'an ancient ruined watchtower at sunset', 'a lively tavern with a roaring fireplace', 'a dark twisting forest with glowing mushrooms', 'sunny rolling green hills with farms and a windmill', 'stormy sea cliffs with a lighthouse', 'a volcanic wasteland with rivers of lava', 'a grand stone city with banners and a busy market', 'a moonlit lake with floating lanterns'];
const SHOTS = ['a wide establishing shot', 'a low-angle heroic shot', 'a close-up on the faces with the scenery behind them', 'an over-the-shoulder view', 'a bird\'s-eye view looking down', 'a dynamic diagonal action shot', 'a symmetrical, centered portrait composition'];
const BASE_LOOK = 'Humorous, family-friendly cartoon caricatures of the people. No text, no letters, no logos, no captions. Wide landscape composition.';
export function styleFor(n, k) { n = Number(n) || 0; return `Art style: ${STYLES[(n * 5 + k * 4) % STYLES.length]}. Setting: ${SETTINGS[(n * 3 + k * 4) % SETTINGS.length]}${k === 2 ? ' (or any other Middle-earth backdrop, or a football-themed setting, that suits this matchup better)' : ''}. Camera: ${SHOTS[(n * 2 + k * 3) % SHOTS.length]}. ${BASE_LOOK}`; }
// Variety in the writing: the Weekly Recap and the Comic Desk story each use a different framing device every week.
const DEVICES = ['a breaking-news broadcast from rival heralds', 'a nature documentary narrating the managers in their natural habitat', 'a courtroom trial with absurd verdicts', 'a ship captain\'s log from a doomed voyage', 'a sports-radio call-in rant', 'a school report card with letter grades only', 'a town crier\'s proclamation', 'a travel-guide review of each house', 'an awards ceremony with silly trophies', 'a weather report forecasting disasters'];
const STYLE = 'Humorous storybook fantasy illustration inspired by Middle-earth, warm painterly colors, family-friendly slapstick, cartoon characters. No text, no letters, no logos, no captions. Wide landscape composition.';
// OpenAI renames its image models often, so ask the API which ones this account can use, newest first.
async function imageModels(forEdit) {
  if (process.env.OPENAI_IMAGE_MODEL) return process.env.OPENAI_IMAGE_MODEL.split(',').map(x => x.trim()).filter(Boolean);
  let ids = [];
  try {
    const r = await fetch(process.env.OPENAI_MODELS_URL || 'https://api.openai.com/v1/models', { headers: { Authorization: 'Bearer ' + process.env.OPENAI_API_KEY } });
    if (r.ok) ids = (await r.json()).data.map(x => x.id).filter(x => /^gpt-image/.test(x));
  } catch {}
  const plain = ids.filter(x => !/\d{4}-\d{2}-\d{2}$/.test(x)), use = plain.length ? plain : ids;
  const ver = x => parseFloat((x.match(/^gpt-image-([\d.]+)/) || [0, 0])[1]) || 0, want = forEdit ? 'sunburst' : 'flare';
  const order = use.slice().sort((a, b) => (ver(b) - ver(a)) || ((b.includes(want) ? 1 : 0) - (a.includes(want) ? 1 : 0)) || a.localeCompare(b));
  const guess = ['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2', 'gpt-image-1.5', 'gpt-image-1'];
  return Array.from(new Set(order.concat(guess)));
}
async function readImage(t) {
  const d = JSON.parse(t).data[0];
  if (d.b64_json) return Buffer.from(d.b64_json, 'base64');
  if (d.url) { const r = await fetch(d.url); if (r.ok) return Buffer.from(await r.arrayBuffer()); }
  throw new Error('no image in reply');
}
async function tryModels(forEdit, prompt, photos, size) {
  const base = forEdit ? (process.env.OPENAI_EDIT_URL || 'https://api.openai.com/v1/images/edits') : (process.env.OPENAI_URL || 'https://api.openai.com/v1/images/generations');
  const Q = process.env.IMAGE_QUALITY || 'medium', variants = [{ size: size || '1536x1024', quality: Q }, { quality: Q }, {}];
  let err = '';
  for (const model of await imageModels(forEdit)) {
    for (const extra of variants) {
      const o = Object.assign({ model, prompt }, extra);
      let r;
      if (forEdit) {
        const fd = new FormData(); Object.entries(o).forEach(([k, v]) => fd.append(k, String(v)));
        photos.forEach(ph => fd.append(photos.length > 1 ? 'image[]' : 'image', new Blob([fs.readFileSync(ph)], { type: /\.png$/i.test(ph) ? 'image/png' : 'image/jpeg' }), path.basename(ph)));
        r = await fetch(base, { method: 'POST', headers: { Authorization: 'Bearer ' + process.env.OPENAI_API_KEY }, body: fd });
      } else r = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.OPENAI_API_KEY }, body: JSON.stringify(o) });
      const t = await r.text();
      if (r.ok) { try { const img = await readImage(t); console.log('used image model', model, forEdit ? '(with photo)' : ''); return img; } catch (e) { err = `${model}: ${e.message}`; break; } }
      err = `${model}: ${r.status} ${t.replace(/\s+/g, ' ').slice(0, 200)}`; console.warn('image request failed:', err);
      if (/does not exist|not found|do not have access|must be verified|invalid_model/i.test(t)) break; // wrong model: go to the next one
      if (r.status === 401 || r.status === 429 || r.status >= 500) throw new Error(err); // key or billing problem: stop
    }
  }
  throw new Error(err || 'no image model worked');
}
export async function makeImage(prompt, photo, size) {
  const photos = [].concat(photo || []).filter(x => x && fs.existsSync(x));
  if (photos.length) {
    const lead = photos.length > 2 ? 'Use the people in the attached photos as the named characters, as described in the scene. Draw each as a funny, friendly cartoon caricature that clearly keeps their real face, hairstyle and features. ' : photos.length > 1 ? 'Use the two people in the attached photos as the two main characters. Draw each as a funny, friendly cartoon caricature that clearly keeps their real face, hairstyle and features, playing the two competing heroes in this scene. ' : 'Use the person in the attached photo as the main character. Draw them as a funny, friendly cartoon caricature that clearly keeps their real face, hairstyle and features, playing the lead role in this scene (replacing the hobbit-like character). ';
    try { return await tryModels(true, lead + prompt, photos, size); }
    catch (e) { console.warn('photo version failed, drawing a generic cartoon instead:', e.message.slice(0, 200)); }
  }
  return await tryModels(false, prompt, undefined, size);
}
// ---- Longer write-ups for the graphic posts (Claude): 100-200 words each, 150-300 for the weekly picture ----
/* ---- Memes: now and then a post borrows one trending meme or bit of internet slang that fits something that really happened. The list below was refreshed December 21, 2026; ask for a refresh every month or two. Text may name or play on a meme; pictures may re-stage the same SITUATION with the costumed managers, never the meme's own character, photo or footage, and never any letters. ---- */
const MEME_BANK = [
  { m: '"6-7" (six seven)', use: 'a nonsense catchphrase with no fixed meaning, said with a wobbling-hands shrug; works for a score, a margin or a result that is meh, or just as a random aside', pic: 'a manager wobbling both hands up and down with a blank shrugging face' },
  { m: '"Huss, huss, huss" / "in this town everybody goes out partying except me"', use: 'a lone person grinding or staying in while everyone else is out; works for a manager left on the sidelines, on a bye, or stuck with a roster full of players on the bench', pic: 'one manager sitting alone on the sidelines breathing in a controlled way while everybody else parties in the distance' },
  { m: 'the "Nihilist Penguin"', use: 'a lone penguin that calmly walks away from the group toward the distant mountains; works for a manager giving up on the season, abandoning a lineup, or walking away from a lost cause', pic: 'a lone cartoon penguin (an ordinary penguin, not a famous clip) waddling away from the group toward far mountains, with a manager watching it go' },
  { m: '"the recorder in the corner"', use: 'the joke about being left out of the fun; works for an eliminated manager, a team on a bye, or a team nobody talks about', pic: 'a manager standing alone in the corner of the stadium holding a recorder while the rest of the league plays' },
  { m: '"the saxophone gets louder"', use: 'a dramatic soundtrack that keeps swelling until the punchline; works for a tense comeback, a Monday night finish or a lead shrinking by the minute', pic: 'a manager sweating at a scoreboard while a huge golden saxophone blasts in the background' },
  { m: '"mogged" and the "-maxxing" suffix', use: 'slang for being dominated or outdone; works for blowouts ("got mogged") and for lineup moves ("bench-maxxing", "waiver-maxxing")', pic: 'a towering manager casting a huge shadow over a tiny shrunken rival' },
  { m: '"cooked" and "locked in"', use: 'slang for a manager who is finished ("cooked") or fully focused ("locked in"); works for blowout losers and hot streaks', pic: 'a manager sitting in a cooking pot with a spoon, or another one with laser focus and a headband' },
  { m: '"fairs" / "fair enough"', use: 'a shrugging agreement; works after a harsh but accurate verdict ("harsh, but fairs")', pic: '' },
  { m: '"LARP" / "larping"', use: 'pretending to be something you are not; works for a manager larping as a contender, a champion or a genius', pic: 'a manager in an oversized homemade crown pretending to be royalty' },
  { m: 'the Randy Marsh side-step dance loop', use: 'a looping side-step dance out of a situation; works for a manager sneaking away from a bad decision', pic: 'a manager looping a casual side-step away from a smoking pile of a lineup' },
  { m: '"This is fine" (the calm figure in the burning room)', use: 'calm denial while everything burns; works for a manager whose team is collapsing but who stays optimistic', pic: 'a manager calmly sipping coffee in a room full of cartoon flames, with no famous character shown' },
  { m: '"Surprised Pikachu" face', use: 'fake shock at an obvious outcome; works for a predictable collapse or a player that finally busted', pic: 'a manager with a hilariously shocked wide-open mouth at an obvious result, with no famous character shown' },
  { m: 'the "distracted boyfriend" format', use: 'a manager eyeing a shiny new thing while the old one looks on; works for waiver pickups, trades and dropping a loyal player', pic: 'a manager turning his head toward a shiny new player while a glaring old player stands behind him' },
  { m: 'the conspiracy-board "red string" meme', use: 'a frantic investigator connecting everything with red string; works for far-fetched theories about why a result happened', pic: 'a manager at a wall of photos and notes linked by red string, looking unhinged' },
  { m: '"NPC" behaviour', use: 'doing the same scripted thing every time; works for a manager who always makes the same predictable move', pic: 'a manager standing perfectly still with a blank stare and a repeating loop of the same action' }
];
function memeNote() {
  const odds = Number(process.env.MEME_ODDS ?? 0.4);
  if (!(Math.random() < odds)) return '';
  const pool = MEME_BANK.slice().sort(() => Math.random() - 0.5), picks = pool.slice(0, Math.random() < 0.2 ? 2 : 1);
  return `\n\nMEME OPTION FOR THIS POST (use ONLY if it genuinely fits something that really happened in the FACTS; if it does not fit, skip it without comment): ${picks.map(p => `${p.m}: ${p.use}${p.pic ? ` (a picture can re-stage the situation as: ${p.pic})` : ''}`).join(' | ')}.
Meme rules: work in at most ${picks.length === 1 ? 'one meme' : 'two memes'}, as a short natural aside in the columnist's voice, the way a funny friend in the group chat would drop it; never explain the meme, never caption it, never force it, never use it on anything about health, money, family or personal life, and keep it about fantasy results only. In an all-praise post only use it in a flattering way. Do not quote any film, show or song lyric: refer to the meme only by its name or phrase. If the "scene" uses the meme, re-stage the same situation with the costumed managers as an original cartoon, never the actual meme character, photo or footage, and no text or letters anywhere.`;
}
const KEEP_MEMES = '\n\nA light internet-meme reference or slang term in the draft is intentional: keep it (fix it only if it is wrong, unkind or off-topic), and keep any meme-style picture idea in the "scene".';
async function claudeText(system, user) {
  const checker = /fact-check(er|ing)|editor of/i.test(system);
  if (!checker && (/"scene"/.test(system) || /You write the weekly stories/.test(system))) system += memeNote(); else if (checker && /"scene"|Headline/.test(system)) system += KEEP_MEMES;
  const call = (extra, max) => fetch(API_URL, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY || '', 'anthropic-version': '2023-06-01' }, body: JSON.stringify(Object.assign({ model: MODEL, max_tokens: max, system, messages: [{ role: 'user', content: user }] }, extra)) });
  let r = await call({ thinking: { type: 'disabled' } }, 12000);
  if (r.status === 400) r = await call({}, 40000);
  if (!r.ok) throw new Error('API error ' + r.status + ' ' + (await r.text()).slice(0, 300));
  const j = await r.json();
  return (j.content || []).filter(c => c.type === 'text').map(c => c.text || '').join('');
}
const WSYSTEM = `You write short, fun pieces for the website of a fantasy football league called "The Return of the Fellowship" (Lord of the Rings theme). You are a funny, warm league columnist with a conversational voice.
For each item you are given, write one piece that goes with its graphic and theme, inside the word range given for that item.
Rules:
- Use ONLY the facts, names and numbers provided. Never invent scores, records, events, or quotes. Double-check every number you write.
- Stay on the theme of the item. For a weekly picture ("poster-comic"), tell a savage, very funny tall tale in Middle-earth flavor about the moment the picture shows (roast fantasy performance only; never health, money or family); the cartoon character is the manager drawn as a cartoon, so write about the manager, and never mention AI or image generation. For the waiver wire item ("poster-waiver"), write like a sharp, funny fantasy analyst: call out the best pickups, any pointless ones, and how the projections changed for each manager, using ONLY the moves and numbers given (projections marked as estimates are rough); no health, money or family jokes.
- Light, friendly ribbing only. Family friendly. No section labels, no bullet lists, no bold. 2 to 4 short paragraphs.
- Vary openings, jokes and sentence shapes across items and avoid the phrases in RECENT WRITE-UPS. Do not start every piece with the manager's name.
- Private background notes about the managers may be used only when it is genuinely funny and flows. Never list them or repeat them word for word.
- Items tagged "Big Win" or "Stat Desk" are full blog posts: write the word range given for the item (200 to 300 words, 3 or 4 paragraphs), opinionated and funny. Build them from the item's facts and from the LEAGUE BRIEF: the standings, each team's scoring and recent form, the head-to-head history, what the result means for the playoff race or the draft lottery. Never pad with invented facts; if something is not in the facts or the brief, leave it out.
- Length: every piece must reach the minimum of its word range (never shorter); items tagged "Weekly Recap" are 600 words or more (range 600 to 800), items tagged "Comic Desk" or "Gandalf's Pick" are 400 words or more, every other piece is 200 words or more. Count your words.
- Stay relevant: everything you write must be about THAT item's own subject (its people, game, numbers and what they mean). Build the length from the item's facts and the LEAGUE BRIEF (standings, form, history, stakes), never with filler, repetition or unrelated tangents.
- Return ONLY a JSON array, no commentary: [{"key":"<the item key exactly>","text":"paragraph one\n\nparagraph two"}].`;
export function parseWriteups(text, items) {
  const m = text.match(/\[[\s\S]*\]/); if (!m) throw new Error('no JSON array in reply');
  const a = JSON.parse(m[0]); if (!Array.isArray(a)) throw new Error('not an array');
  const out = [];
  items.forEach(it => {
    const w = a.find(x => x && x.key === it.key); if (!w || typeof w.text !== 'string') throw new Error('missing piece for ' + it.key);
    const t = w.text.replace(/\*\*/g, '').trim(), n = t.split(/\s+/).length;
    if (n < it.words[0] || n > it.words[1] * 1.5) throw new Error(`${it.key} is ${n} words, wanted ${it.words[0]} to ${it.words[1]}`);
    out.push({ key: it.key, sig: it.sig, text: t, date: new Date().toISOString() });
  });
  return out;
}
export async function writeupStep(items, notes = '', brief = '') {
  if (!process.env.ANTHROPIC_API_KEY && !process.env.API_URL) return;
  let list = []; try { list = JSON.parse(fs.readFileSync('writeups.json', 'utf8')); if (!Array.isArray(list)) list = []; } catch {}
  const todo = items.filter(i => !list.some(w => w.key === i.key && w.sig === i.sig));
  if (!todo.length) { console.log('write-ups are up to date'); return; }
  const recent = list.slice(0, 6).map(w => w.text.slice(0, 300)).join('\n---\n');
  let memo = ''; try { memo = JSON.parse(fs.readFileSync('stories.json', 'utf8')).slice(0, 14).map(x => `${x.head}: ${x.gist || String(x.body).replace(/\s+/g, ' ').slice(0, 200)}`).join('\n'); } catch {}
  const user = `${brief ? 'LEAGUE BRIEF (extra facts you may use, never anything beyond them):\n' + String(brief).slice(0, 24000) + '\n\n' : ''}RECENT STORIES (for context; you may refer back to them if it is true to the facts):\n${memo || '(none)'}\n\nITEMS:\n${JSON.stringify(todo, null, 1)}\n\nRECENT WRITE-UPS (do not repeat their jokes or phrasing):\n${recent || '(none)'}${notes ? '\n\nPRIVATE BACKGROUND NOTES:\n' + notes : ''}`;
  let done = [], err = '';
  for (let c = 0; c < todo.length; c += 5) { // five pieces per request keeps each answer complete
    const part = todo.slice(c, c + 5), u = user.replace(JSON.stringify(todo, null, 1), JSON.stringify(part, null, 1)); let got; err = '';
    for (let t = 0; t < 3 && !got; t++) {
      try { got = parseWriteups(await claudeText(WSYSTEM, u + (err ? `\n\nYour previous answer was rejected: ${err}. Fix that and return the JSON array again.` : '')), part); }
      catch (e) { err = e.message; console.warn('write-up attempt', t + 1, 'failed:', err); }
    }
    if (got) done = done.concat(got); else console.warn('skipped a batch of write-ups: ' + err);
  }
  if (!done.length) throw new Error('no valid write-ups: ' + err);
  list = done.concat(list.filter(w => !done.some(d => d.key === w.key))).slice(0, 400);
  fs.writeFileSync('writeups.json', JSON.stringify(list, null, 1));
  console.log(`wrote ${done.length} write-ups`);
}
export async function recapStep(r, now = Date.now()) {
  if (process.env.RECAP === 'no' || !r || !process.env.OPENAI_API_KEY) return;
  const key = `wk${r.week}-recap`;
  let list = []; try { list = JSON.parse(fs.readFileSync('posters.json', 'utf8')); if (!Array.isArray(list)) list = []; } catch {}
  if (list.some(x => x.key === key)) { console.log('recap picture already made for', key); return; }
  fs.mkdirSync('posters', { recursive: true });
  const png = await makeImage(r.scene + ' ' + styleFor(r.week, 0), r.photos), file = `posters/${key}.png`;
  fs.writeFileSync(file, png);
  list.unshift({ key, kind: 'recap', week: r.week, date: new Date(now).toISOString(), head: `Weekly Recap: Week ${r.week}`, caption: '', facts: '', scene: r.scene, file, managers: r.names });
  fs.writeFileSync('posters.json', JSON.stringify(list.slice(0, 400), null, 1));
  console.log('made recap picture', file);
}
const costumeRef = n => { const k = String(n).toLowerCase(); return [`portraits/${k}.jpg`, `chars/${k}.jpg`, `${k}.jpg`].find(f => fs.existsSync(f)) || null; }; // the costumed character first, the real photo only as a last fallback
// Season Recap picture: one scene with the whole league (all ten photos): the champion crowned, the Toilet Bowl loser with the caddy bag, everyone else celebrating or suffering.
export async function seasonStep(brief, season, now = Date.now()) {
  if (!process.env.OPENAI_API_KEY || !/THE SEASON IS OVER/.test(brief || '')) return;
  const key = `s${season}-season`;
  let list = []; try { list = JSON.parse(fs.readFileSync('posters.json', 'utf8')); if (!Array.isArray(list)) list = []; } catch {}
  if (list.some(x => x.key === key)) { console.log('season picture already made for', key); return; }
  const g = re => ((brief.match(re) || [])[1] || '').trim();
  const champ = g(/Champion: ([^.]+)\./), second = g(/Runner-up: ([^.]+)\./), punished = g(/who takes the punishment: ([^.\n]+)/);
  const names = ['Tadhg', 'Chandler', 'Hailey', 'Bryce', 'David', 'Jason', 'Llorente', 'JP', 'TY', 'Dambro'], refs = names.map(n => [n, costumeRef(n)]).filter(x => x[1]), photos = refs.map(x => x[1]);
  const who = n => { const i = refs.findIndex(x => x[0].toLowerCase() === n.toLowerCase()); return i >= 0 ? `${n} (the costumed character in attached picture ${i + 1})` : n; };
  const rest = names.filter(n => ![champ, second, punished].some(x => x.toLowerCase() === n.toLowerCase())).map(who).join(', ');
  const scene = `A grand end-of-season celebration in a Middle-earth style great hall and courtyard, one big crowded scene with all ${photos.length} league members as funny friendly cartoon caricatures. ${champ ? `${who(champ)} is crowned the champion on a high stone throne, raising a glowing golden ring-shaped trophy while cheering.` : ''} ${second ? `${who(second)} stands beside the throne, a good sport but clearly gutted.` : ''} ${punished ? `${who(punished)} trudges across the front of the scene dragging a huge golf bag and clubs, exhausted but laughing, the loser who must caddy 18 holes.` : ''} ${rest ? `Everyone else (${rest}) is feasting, cheering, groaning or laughing around the hall.` : ''} Keep each person's real face recognisable. Do not copy any film characters.`;
  fs.mkdirSync('posters', { recursive: true });
  const png = await makeImage(scene + ' ' + styleFor(40, 3), photos), file = `posters/${key}.png`;
  fs.writeFileSync(file, png);
  list.unshift({ key, kind: 'season', season, date: new Date(now).toISOString(), head: `The ${season} season in review`, caption: '', facts: '', scene, file, managers: names });
  fs.writeFileSync('posters.json', JSON.stringify(list.slice(0, 400), null, 1));
  console.log('made season picture', file);
}
export async function pickStep(pick, now = Date.now()) {
  if (process.env.RECAP === 'no' || !pick || !process.env.OPENAI_API_KEY) return;
  const key = `wk${pick.week}-pick`;
  let list = []; try { list = JSON.parse(fs.readFileSync('posters.json', 'utf8')); if (!Array.isArray(list)) list = []; } catch {}
  if (list.some(x => x.key === key)) { console.log('pick picture already made for', key); return; }
  fs.mkdirSync('posters', { recursive: true });
  const png = await makeImage(pick.scene + ' ' + styleFor(pick.week, 2), pick.photos), file = `posters/${key}.png`;
  fs.writeFileSync(file, png);
  list.unshift({ key, kind: 'pick', week: pick.week, date: new Date(now).toISOString(), head: `Gandalf's Pick of the Week: ${pick.names.join(' vs ')}`, caption: '', facts: '', scene: pick.scene, file, managers: pick.names });
  fs.writeFileSync('posters.json', JSON.stringify(list.slice(0, 400), null, 1));
  console.log('made pick picture', file);
}
export async function comicStep(comics, week, now = Date.now()) {
  if (!process.env.OPENAI_API_KEY) { console.log('OPENAI_API_KEY not set: skipping the weekly picture'); return; }
  if (!comics || !comics.length) { console.log('no picture ideas this week'); return; }
  const kind = process.env.COMIC_KIND || KINDS.map((_, i) => KINDS[(Number(week) + i) % KINDS.length]).find(k => comics.some(x => x.kind === k)), c = comics.find(x => x.kind === kind) || comics[0], key = `wk${c.week}-${c.kind}`;
  let list = []; try { list = JSON.parse(fs.readFileSync('posters.json', 'utf8')); if (!Array.isArray(list)) list = []; } catch {}
  if (list.some(x => x.key === key)) { console.log('picture already made for', key); return; }
  fs.mkdirSync('posters', { recursive: true });
  const png = await makeImage(c.scene + ' ' + styleFor(c.week, 1), c.photo), file = `posters/${key}.png`;
  fs.writeFileSync(file, png);
  list.unshift({ key, kind: c.kind, week: c.week, date: new Date(now).toISOString(), head: c.head, caption: c.caption, facts: c.facts, scene: c.scene, file, managers: [c.name] });
  fs.writeFileSync('posters.json', JSON.stringify(list.slice(0, 400), null, 1));
  console.log('made picture', file);
  return list[0];
}

// ---- April draft reveal: DRAFT_MODE=draw (April 12th) writes draft-order.json; DRAFT_MODE=posts (April 13th) writes draftposts.json ----
async function withPage(fn, query = '') {
  const html = fs.readFileSync('index.html');
  const srv = http.createServer((q, r) => { const js = /^\/(stories|snapshots|predictions|injuries|posters|writeups|draft-order|draftposts|draftextra|matchup-notes|winners)\.json/.test(q.url); r.setHeader('Content-Type', js ? 'application/json' : 'text/html'); r.end(js ? '[]' : html); });
  await new Promise(ok => srv.listen(0, ok));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`http://localhost:${srv.address().port}/${query}`);
    await page.waitForFunction(() => typeof drawLottery === 'function' && typeof SEASON_RESULTS !== 'undefined' && SEASON_RESULTS[SEASON] && typeof TPICKS !== 'undefined' && TPICKS !== null, null, { timeout: 120000 });
    await page.waitForTimeout(2000);
    return await fn(page);
  } finally { await browser.close(); srv.close(); }
}
async function draftDraw() {
  let old = null; try { old = JSON.parse(fs.readFileSync('draft-order.json', 'utf8')); } catch {}
  const seed = crypto.randomInt(1, 2147483000);
  const o = await withPage(page => page.evaluate(s => makeDraft(s), seed));
  if (!o || !Array.isArray(o.order) || o.order.length !== 10 || new Set(o.order.map(x => x.id)).size !== 10) throw new Error('the draw did not produce 10 different managers');
  if (old && String(old.year) === String(o.year) && process.env.DRAFT_FORCE !== 'yes') { console.log(`The ${o.year} order was already drawn on ${old.drawn}. Not drawing again (use the redraw option to override).`); return; }
  o.drawn = new Date().toISOString();
  fs.writeFileSync('draft-order.json', JSON.stringify(o, null, 1) + '\n');
  if (old) fs.writeFileSync('draftposts.json', '[]\n'); // a redraw makes the old posts wrong
  console.log(`Drew the ${o.year} order with seed ${seed}: ` + o.order.map(x => `${x.pick}. ${x.name}`).join(', '));
}
const ORDERSYSTEM = `You write ONE long blog post for the website of a fantasy football league called "The Return of the Fellowship" (Lord of the Rings theme). The league just revealed its draft order, drawn by lottery. The post covers the WHOLE draft order: every one of the ten managers gets real attention. You are a savage, very funny league columnist.
Rules:
- Return ONLY one JSON object, no commentary, no code fences: {"head":"headline","body":"paragraph one\\n\\nparagraph two","scene":"..."}.
- The body is 1,500 to 1,580 words (never under 1,450), 14 to 18 paragraphs, no bullet lists, no bold, no section labels.
- Go through the draft order slot by slot, from 1 to 10, giving every manager a paragraph or two: the slot they drew, what it means in a SNAKE draft (back-to-back picks at the turn), how their regular-season finish and the lottery odds played into it, and above all the TRADED PICKS: use the "WHAT EACH MANAGER HOLDS" section. Many managers will hold picks that are not their own. A manager who drew slot 5 but traded away their early-round picks does NOT get those picks; whoever owns the pick gets it. Say who really holds the early picks (rounds 1 to 3), who has extra picks, who gave picks away and who has a pile of late picks, with the actual overall pick numbers. Then wrap up with who wins the draft on paper, who loses it, and bold predictions.
- Work in something from each manager's league history in the brief (titles, runner-up finishes, Toilet Bowl, rivalries) where it is funny.
- Roast fantasy football performance, drafting decisions and the draft slot without mercy, but never joke about health, money struggles or family. Teasing about fandom, quirks and league history is fine.
- Nobody has drafted yet. Do NOT name real NFL players or predict who gets drafted.
- Use ONLY the facts, numbers and names in the brief. Never invent trades, picks, scores or events. Double-check every pick number and every owner. Never quote lines from books or films. No emoji.
- The private background notes may be used only as light quips, only where it is funny and flows, never listed or repeated word for word.
- "scene" is one or two sentences describing ONLY the setting of a funny picture of the lottery reveal: a grand Middle-earth style hall with a giant lottery drum and numbered banners. Do not describe the people (they are added separately). Family friendly, no text or lettering, no exact film characters.`;
const jsonObj = txt => { // finds the first complete, valid JSON object in the reply, even if the model wrote extra text or a second object after it
  const s = String(txt); let lastErr = 'no JSON object in the reply';
  for (let i = s.indexOf('{'); i !== -1; i = s.indexOf('{', i + 1)) {
    let depth = 0, inStr = false, esc = false;
    for (let j = i; j < s.length; j++) {
      const ch = s[j];
      if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true; else if (ch === '{') depth++; else if (ch === '}' && --depth === 0) { try { const o = JSON.parse(s.slice(i, j + 1)); if (o && typeof o === 'object' && Object.keys(o).length) return o; } catch (e) { lastErr = e.message; } break; }
    }
  }
  throw new Error(lastErr);
};
async function draftWrite() { // the Draft Order post: ONE 1,500-word post about the whole order, with the traded picks taken into account, and one picture
  let o; try { o = JSON.parse(fs.readFileSync('draft-order.json', 'utf8')); } catch { throw new Error('draft-order.json is missing: run the draw first'); }
  let brief = await withPage(async page => { await page.evaluate(x => { DRAFT_ORDER = x; }, o); return page.evaluate(() => draftBrief()); });
  if (process.env.MANAGER_NOTES) brief += '\n\n' + process.env.MANAGER_NOTES.trim();
  let mem = ''; try { const all = JSON.parse(fs.readFileSync('stories.json', 'utf8')); mem = '\n\nLEAGUE MEMORY (gists of earlier stories, for callbacks):\n' + all.filter(s => /recap|season|champion/i.test(s.tag || '')).slice(0, 14).map(s => `${s.head}: ${s.gist || String(s.body).slice(0, 260)}`).join('\n'); } catch {}
  const post = await draftAiPost({ label: 'the Draft Order post', system: ORDERSYSTEM, kind: 'order', ask: `Write the Draft Order post covering all ten managers.\n\n${brief}${mem}`, facts: brief + mem, lo: 1450, hi: 1800, minParas: 12 });
  let file = '';
  const names = o.order.map(x => x.name);
  if (process.env.OPENAI_API_KEY) {
    try { file = await winnersPicture(post.scene + ' Show the lottery reveal: the first manager has just won the top spot, and the last manager has the final spot.', names[0], names[names.length - 1], 11, 4, `posters/draft-order-${o.year}.jpg`); }
    catch (e) { console.warn('Draft Order picture skipped:', e.message.slice(0, 150)); }
  }
  fs.writeFileSync('draftposts.json', JSON.stringify([{ key: `draft-${o.year}-order`, year: String(o.year), tag: 'Draft Order', pick: 0, managers: names, head: post.head, body: post.body, scene: post.scene, file, date: new Date().toISOString() }], null, 1) + '\n');
  console.log(`wrote the Draft Order post for ${o.year}: ${post.body.split(/\s+/).length} words`);
}

// ---- One-time site artwork (run by hand: Actions > Run workflow > draft = art). Writes banner.jpg and backdrop.jpg. ----
function toJpg(png, file, width) {
  fs.writeFileSync(file + '.tmp', png);
  try { execFileSync('convert', [file + '.tmp', '-resize', width + 'x>', '-quality', '82', file]); fs.unlinkSync(file + '.tmp'); }
  catch { fs.renameSync(file + '.tmp', file); console.warn('ImageMagick not available: saved the full-size picture as is'); }
}
// ---- Holiday decorations for the Primetime card: one wide picture per holiday, made once (Run workflow > draft = holidays; "only" can name a few to redo, such as thanksgiving). Saved as holiday/<name>.jpg. ----
const HOLIDAY_ART = {
  'thanksgiving': 'warm autumn Thanksgiving decorations: a cornucopia overflowing with pumpkins, gourds, apples and corn, falling red, orange and golden leaves, wheat sheaves, candles',
  'black-friday': 'bold Black Friday sale decorations: black and gold shopping bags, glittering price tags with no writing, ribbons, balloons and sparkling confetti',
  'christmas-eve': 'cozy Christmas Eve decorations: glowing string lights, a snowy pine garland, hanging stockings by a fireplace, candles in the window, gentle falling snow, ornaments',
  'christmas-day': 'joyful Christmas Day decorations: a decorated Christmas tree with ornaments, wrapped presents with bows, a holly wreath, red and gold baubles, candy canes, falling snow',
  'new-years-eve': 'glamorous New Year\'s Eve decorations: bursting fireworks, gold and silver confetti, streamers, party hats, sparkling stars, a festive midnight sky',
  'new-years-day': 'fresh New Year\'s Day decorations: golden fireworks at dawn, confetti, streamers, balloons, sparkling stars and a bright hopeful sunrise glow',
};
async function holidaysStep() {
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not set');
  const only = (process.env.ONLY || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
  fs.mkdirSync('holiday', { recursive: true });
  for (const [slug, art] of Object.entries(HOLIDAY_ART)) {
    const file = `holiday/${slug}.jpg`;
    if (only.length ? !only.some(o => slug.includes(o)) : fs.existsSync(file)) continue;
    try {
      const prompt = `A wide festive banner of ${art}. The decorations frame the left, right, top and bottom edges, and the middle is calm, softly out of focus and a little darker so white text can be read on top of it. Rich, warm, painterly storybook style. No text, no letters, no numbers, no people, no faces, no logos, no sports equipment.`;
      toJpg(await makeImage(prompt, [], '1536x1024'), file, 1400); console.log('wrote', file);
    } catch (e) { console.warn('holiday picture skipped for', slug, e.message.slice(0, 160)); }
  }
}
// ---- Matchup-card themes for the This Week tab: 4 wide pictures per theme, made once (Run workflow > draft = themes; "only" can name a theme such as rivalry or toilet to redo). Saved as themes/<theme>-<1..4>.jpg; the page picks one per matchup. ----
const THEME_ART = {
  championship: ['a grand golden throne hall with white tree banners, shafts of golden light and a crown resting on a stone seat', 'a triumphant golden sunrise over a white stone city on a mountainside with waving gold banners', 'a golden laurel crown and a sword on a velvet cushion beneath glowing torches in a grand hall', 'a hilltop victory celebration with golden banners, fireworks-like sparks and a great white tree in bloom'],
  playoffs: ['a stone fortress city at dusk with gleaming shields and banners hanging from the walls and a white tree courtyard', 'rows of knights\' shields and spears glinting before a great castle gate under a stormy golden sky', 'a battlefield camp at twilight with tall banners, campfires and distant mountains', 'a torchlit castle wall with crossed swords above a heavy wooden gate'],
  toilet: ['a volcanic wasteland with rivers of glowing lava, black jagged rocks and a dark tower under an ember-red sky', 'a smoking fiery mountain with ash clouds and a lone burning watchtower silhouette', 'a scorched, cracked plain with drifting embers, broken swords and a glowing red horizon', 'a dark misty swamp with ghostly lights, mud and a crooked ruined tower'],
  rivalry: ['two rival armies of knights with opposing banners facing each other across a green field, crossed swords in the sky', 'two enormous crossed swords planted in the ground between two opposing castle banners at sunrise', 'a stormy bridge between two stone towers with clashing red and blue banners', 'a dramatic duel arena with a ring of torches, crossed swords and cheering banner flags'],
  'gp-chosen': ['a radiant golden sunrise over emerald green hills with a blooming white tree, glowing gold light rays and bright blue sky', 'a triumphant bright victory scene with golden banners, laurel leaves and sparkling gold light over a sunlit white stone courtyard', 'a vivid sunny meadow of flowers beneath a rainbow-colored sky with a golden crown-shaped glowing ring of light and fluttering gold banners'],
  'gp-passed': ['a vivid stormy twilight sky of purple, magenta and orange over rocky hills with a lone torn red banner', 'a dramatic bright crimson and violet sunset over a stone ruin with drifting embers and a fallen sword', 'a colorful moody teal and indigo misty valley with glowing lanterns and a broken wooden signpost'],
  regular: ['rolling green hills with round-door cottages, a winding path and a golden ring glinting on a mossy stone', 'a cozy village green with a tavern, lanterns and long wooden tables under a warm evening sky', 'a misty forest road with a signpost, lanterns and distant blue mountains', 'a peaceful river valley with a stone bridge, wildflowers and soft golden light'],
};
async function themesStep() {
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not set');
  const only = (process.env.ONLY || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
  fs.mkdirSync('themes', { recursive: true });
  for (const [name, scenes] of Object.entries(THEME_ART)) {
    for (let i = 0; i < scenes.length; i++) {
      const file = `themes/${name}-${i + 1}.jpg`;
      if (only.length ? !only.some(o => name.includes(o)) : fs.existsSync(file)) continue;
      try {
        const prompt = `A wide painterly fantasy banner: ${scenes[i]}. Rich storybook illustration style with a medieval high-fantasy mood. The composition is wide and horizontal with the main detail near the edges and a calmer middle, vibrant, vivid, saturated, high-contrast and richly colored with bright lighting, a clean composition. No text, no letters, no numbers, no people, no faces, no logos, no named movie characters, no sports equipment.`;
        toJpg(await makeImage(prompt, [], '1536x1024'), file, 1200); console.log('wrote', file);
      } catch (e) { console.warn('theme picture skipped for', file, e.message.slice(0, 160)); }
    }
  }
}
// ---- Primetime "Winners & Losers": after each finished primetime or holiday game, Claude writes a ~1,000-word fantasy post about who beat or missed Sleeper's projections in that game, with an AI picture. Saved in winners.json (the Live tab shows each for 36 hours; the file keeps them for the league's memory). ----
const WLSYSTEM = `You write ONE live-blog post for the website of a fantasy football league called "The Return of the Fellowship" (Lord of the Rings theme). The post is "Primetime Winners and Losers": it is a next-morning wrap-up of the NFL game or games played on ONE day that are not Sunday or Monday games (Thursday, Friday, Saturday or holiday games). When the FACTS list several games, cover them together as one post and say which game each player or moment came from. It covers what those games did to the league's fantasy managers.
How to write it:
- Use ONLY the numbers in the FACTS. Never invent a stat, a score, a projection or a player. Every player's real points and Sleeper projection are given.
- Winners and losers come in many kinds. Use whichever kinds the FACTS support and pick the 7 to 9 most interesting, and label them in the writing (for example "Winner: ..." and "Loser: ..."):
  WINNERS: a player who beat his Sleeper projection by the most; the biggest raw haul of the night; the manager who gained the most ground on his matchup opponent from this game (matchup swing); a manager who got big production from several starters in this game.
  LOSERS: a player who missed his projection by the most; a dud (a starter with a tiny score, especially next to a big projection); bench regret, meaning a manager who left a big scorer on the bench (say what the player scored and, when given, what the player he started instead scored); a manager who lost ground on his matchup opponent from this game.
  Give the biggest gaps the most space, and say the real numbers (points, projection, margin).
- Also say what the game did to each manager's matchup this week (who gained ground, who is in trouble, who still has players to play), using the matchup context in the FACTS.
- Structure: a hook paragraph about the game or games themselves, then the winners, then the losers, then a short bench-regret paragraph if the FACTS have bench scorers, then what it means for the rest of the week. Paragraphs separated by a blank line, 11 to 14 paragraphs.
- Length: between 1,000 and 1,080 words, 11 to 14 paragraphs. Never under 950.
- Voice: a funny, opinionated league columnist with a light Lord of the Rings flavor. Do not quote the books or films. Be savage only about fantasy decisions and fantasy results. Never joke about anyone's health, money, family or personal life. Be respectful to real NFL players: joke about their fantasy production, never about them as people, and be gentle if a player left hurt.
- Call managers by the first names given, exactly. Do not use any league notes or personal details.
- Return ONLY one JSON object, no commentary, no code fences: {"head":"punchy headline that names the game or the night","body":"paragraphs separated by a blank line","scene":"one or two sentences describing a picture","gist":"up to 70 words with the key facts, for the league's memory"}.
- "scene": a funny cartoon in a Middle-earth style setting with a football. Call the two managers only "the winner" (the biggest winner: celebrating in golden sunlight, and the only one who gets any victory prop such as a golden ring, trophy or laurel crown) and "the loser" (the biggest loser: slumped and being rained on by a small storm cloud, with no prize or trophy). Never swap those two roles. No text, no letters, no logos, no real players' faces, no named movie characters.`;
const WLCHECK = `You are the fact-checker and editor of ONE fantasy football post. Compare the DRAFT to the FACTS. Fix any number, name, score or claim that the FACTS do not support; remove anything invented; keep the voice, the length (1,000 to 1,080 words) and the structure. Make sure no joke touches anyone's health, money, family or personal life. Return ONLY one JSON object: {"head":"...","body":"...","scene":"...","gist":"...","changes":"one sentence on what you changed, or none"}.`;
async function winnersPicture(scene, win, lose, styleN, styleK, file) { // win and lose are manager names (or null); the costumed characters are attached in that order and the prompt pins each role to its picture
  const refs = [win, lose].map(n => n && costumeRef(n) ? [n, costumeRef(n)] : null);
  const have = refs.filter(Boolean);
  let who = '';
  if (refs[0] && refs[1]) who = ` IMPORTANT, do not swap these two: attached picture 1 is ${refs[0][0]}, the WINNER. Draw exactly that costumed character, joyful and celebrating, standing in warm golden sunlight with his arms raised, clearly the happy one, and he is the only one holding any prize, trophy or ring. Attached picture 2 is ${refs[1][0]}, the LOSER. Draw exactly that costumed character, gloomy and slumped, with a small storm cloud raining on him alone, holding nothing. Keep each character's own costume and face from his own picture.`;
  else if (refs[0]) who = ` The one manager shown is ${refs[0][0]}, the WINNER: draw exactly the costumed character in the attached picture, joyful and celebrating in warm golden sunlight.`;
  else if (refs[1]) who = ` The one manager shown is ${refs[1][0]}, the LOSER: draw exactly the costumed character in the attached picture, gloomy and slumped under a small storm cloud, holding nothing.`;
  const png = await makeImage(who.trim() + ' ' + scene + ' ' + styleFor(styleN, styleK), have.map(x => x[1]));
  fs.mkdirSync('posters', { recursive: true }); toJpg(png, file, 1400); console.log('made', file);
  return file;
}
async function winnersCaptions(e) { // an Instagram caption (e.ig) and a two-sentence Live tab teaser (e.teaser) for a Winners and Losers post, only the ones it does not have yet
  let did = false;
  if (!e.ig) { try { const c = String(await claudeText(IGSYSTEM, `POST TITLE: ${e.head}\n\n${e.body}`)).trim().replace(/^["']|["']$/g, ''); if (c.length >= 120 && c.length <= 1500 && /link in bio/i.test(c)) { e.ig = c; did = true; } else console.warn('Instagram caption rejected for', e.key); } catch (er) { console.warn('Instagram caption skipped:', er.message.slice(0, 100)); } }
  if (!e.teaser) { try { const c = String(await claudeText(TSYSTEM, `POST TITLE: ${e.head}\n\n${e.body}`)).trim().replace(/^["']|["']$/g, '').replace(/\s+/g, ' '), n = (c.match(/[.!?](\s|$)/g) || []).length, w = c.split(/\s+/).length; if (n >= 2 && n <= 3 && w >= 20 && w <= 70) { e.teaser = c; did = true; } else console.warn('teaser rejected for', e.key); } catch (er) { console.warn('teaser skipped:', er.message.slice(0, 100)); } }
  return did;
}
async function primetimeStep() {
  if (!process.env.ANTHROPIC_API_KEY && !process.env.API_URL) throw new Error('ANTHROPIC_API_KEY is not set');
  if (/cap/i.test(process.env.ONLY || '')) { // add the Instagram caption and teaser to posts that lack them (Run workflow: draft = winners, only = caption)
    let list = []; try { list = JSON.parse(fs.readFileSync('winners.json', 'utf8')); } catch {}
    let changed = false; for (const e of list.slice(0, 6)) if (await winnersCaptions(e)) changed = true;
    if (changed) { fs.writeFileSync('winners.json', JSON.stringify(list, null, 1) + '\n'); console.log('Added captions to the winners and losers posts.'); } else console.log('Nothing to add.');
    return;
  }
  if (/pic/i.test(process.env.ONLY || '')) { // redraw the picture of the newest post (Run workflow: draft = winners, only = picture)
    let list = []; try { list = JSON.parse(fs.readFileSync('winners.json', 'utf8')); } catch {}
    const e = list[0]; if (!e) { console.log('There is no winners post to redraw.'); return; }
    const n = (String(e.file || '').match(/-v(\d+)\.jpg$/) || [0, 1])[1] * 1 + 1;
    e.file = await winnersPicture(e.scene, (e.managers || [])[0] || null, (e.managers || [])[1] || null, list.length + n, n % 3, `posters/winners-${String(e.key).replace(/[^a-z0-9-]/gi, '-')}-v${n}.jpg`);
    fs.writeFileSync('winners.json', JSON.stringify(list, null, 1) + '\n'); console.log('Redrew the picture for ' + e.key); return;
  }
  let games = [];
  try { games = await withPage(async page => { await page.evaluate(async () => { await Promise.all([loadNfl(), loadPlayers(), loadProj()].map(p => Promise.resolve(p).catch(() => {}))); }).catch(e => console.warn('loading the page data failed:', e.message.slice(0, 120)));
    try { // the page could not read ESPN from inside the job's browser, so read the last four days of games here and hand them to the page
      const ymd = d => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }).replace(/-/g, ''), nowT = Date.now(), base = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
      const urls = [base].concat([0, 1, 2, 3, 4].map(k => `${base}?dates=${ymd(nowT - k * 86400e3)}`)), seen = new Map(), notes = [];
      for (const url of urls) {
        try {
          const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; fellowship-site)', Accept: 'application/json' } });
          if (!res.ok) { notes.push(`${url.split('scoreboard')[1] || 'default'} -> ${res.status}`); continue; }
          ((await res.json()).events || []).forEach(ev => seen.set(ev.id, ev));
        } catch (e) { notes.push(`${url.split('scoreboard')[1] || 'default'} -> ${e.message.slice(0, 60)}`); }
      }
      if (notes.length) console.warn('ESPN scoreboard answers that failed: ' + notes.join('; '));
      if (!seen.size) throw new Error('ESPN gave no games at all');
      const j = { events: Array.from(seen.values()) }; const n = await page.evaluate(j2 => { NFL = parseNfl(j2); NFL_ERR = false; return NFL.length; }, j);
      console.log(`ESPN games read by the job: ${n} (from the last four days)`);
    } catch (e) { console.warn('ESPN scoreboard problem:', e.message.slice(0, 160)); } const r = await page.evaluate(() => { const f = primetimeFacts(); return { f, dbg: f.dbg }; }); console.log('Primetime check: ' + r.dbg); return r.f; }); } catch (e) { console.warn('could not read the primetime games:', e.message.slice(0, 160)); return; }
  let all = []; try { all = JSON.parse(fs.readFileSync('winners.json', 'utf8')); if (!Array.isArray(all)) all = []; } catch {}
  const have = new Set(all.map(x => x.key));
  // One post per game day, written the morning after: every primetime, holiday and other non-Sunday game played on the same Eastern day is covered together.
  const todayET = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }), byDay = {};
  games.filter(g => g.day && g.day < todayET && !have.has(`${g.season}-${g.week}-${g.id}`)).forEach(g => { (byDay[g.day] = byDay[g.day] || []).push(g); });
  const todo = Object.keys(byDay).sort().map(day => { const gs = byDay[day], mg = {}; gs.forEach(x => Object.assign(mg, x.mg)); return { id: 'd' + day, day, season: gs[0].season, week: gs[0].week, tag: gs.length === 1 ? gs[0].tag : 'Primetime', games: gs, away: gs[0].away, home: gs[0].home, rows: [].concat(...gs.map(x => x.rows)), bench: [].concat(...gs.map(x => x.bench)), mg }; }).filter(g => g.rows.length && !have.has(`${g.season}-${g.week}-${g.id}`));
  if (!todo.length) { console.log('No new finished primetime games to write about.'); return; }
  for (const g of todo) {
    const key = `${g.season}-${g.week}-${g.id}`, f1 = x => Number(x).toFixed(1);
    try {
      const gap = r => r.proj == null ? null : r.pts - r.proj;
      const line = r => `${r.mgr}: ${r.name} (${r.pos}, ${r.team}${r.slot ? ', started at ' + r.slot : ''}) scored ${f1(r.pts)}, Sleeper projected ${r.proj == null ? 'nothing' : f1(r.proj)}${gap(r) == null ? '' : `, ${gap(r) >= 0 ? 'beat it by ' : 'missed it by '}${f1(Math.abs(gap(r)))}`}`;
      const withP = g.rows.filter(r => gap(r) != null), byGap = withP.slice().sort((a, b) => gap(b) - gap(a));
      const net = {}; withP.forEach(r => { net[r.mgr] = (net[r.mgr] || 0) + gap(r); });
      const mgrs = Array.from(new Set(g.rows.map(r => r.mgr).concat(g.bench.map(r => r.mgr))));
      const gp = {}; g.rows.forEach(r => { gp[r.mgr] = (gp[r.mgr] || 0) + r.pts; }); // points each manager's starters scored in this game
      const swing = {}, regret = {};
      mgrs.forEach(n => { const m = g.mg[n]; swing[n] = m && m.opp ? (gp[n] || 0) - (gp[m.opp] || 0) : 0; });
      g.bench.forEach(r => { if (r.startedInstead != null && r.pts > r.startedInstead) regret[r.mgr] = (regret[r.mgr] || 0) + (r.pts - r.startedInstead); });
      const score = {}; mgrs.forEach(n => { score[n] = (net[n] || 0) + 0.5 * (swing[n] || 0) - (regret[n] || 0); });
      const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
      const win0 = ranked.length && ranked[0][1] > 0 ? ranked[0][0] : null, lose0 = ranked.length > 1 && ranked[ranked.length - 1][1] < 0 ? ranked[ranked.length - 1][0] : null;
      const topHaul = g.rows.slice().sort((a, b) => b.pts - a.pts).slice(0, 4), duds = g.rows.filter(r => r.pts <= 4 && (r.proj == null || r.proj >= 8)).sort((a, b) => a.pts - b.pts).slice(0, 4);
      const sg = x => (x >= 0 ? '+' : '') + f1(x);
      const facts = [`GAMES PLAYED ON ${g.day} (all finished; write about them together as one night/day of football): ${g.games.map(x => `${x.away.name} ${x.away.score} at ${x.home.name} ${x.home.score}${x.tag && x.tag !== 'Primetime' ? ' (' + x.tag + ')' : ''}${x.tv ? ' on ' + x.tv : ''}`).join('; ')}. Season ${g.season}, Week ${g.week}.`,
        `LEAGUE STARTERS IN THIS GAME (every one):\n${g.rows.slice().sort((a, b) => (gap(b) ?? -99) - (gap(a) ?? -99)).map(line).join('\n')}`,
        `NET FOR EACH MANAGER vs SLEEPER'S PROJECTIONS (actual minus projection, summed over their starters in this game): ${Object.entries(net).sort((a, b) => b[1] - a[1]).map(([n, v]) => `${n} ${sg(v)}`).join('; ') || 'not available'}`,
        `THE PICTURE SHOWS: ${win0 ? win0 + ' as the biggest winner' : 'no winner'} and ${lose0 ? lose0 + ' as the biggest loser' : 'no loser'}. If the headline names a manager, it must be one of these two, and a headline that names two managers must name exactly these two.`,
        `BIGGEST RAW HAULS: ${topHaul.map(r => `${r.name} (${r.mgr}) ${f1(r.pts)}`).join('; ') || 'none'}`,
        `DUDS (starters who scored 4 or fewer): ${duds.map(r => `${r.name} (${r.mgr}) scored ${f1(r.pts)}${r.proj != null ? ` against a ${f1(r.proj)} projection` : ''}`).join('; ') || 'none'}`,
        `MATCHUP SWING FROM THIS GAME (points the manager's starters scored in this game minus the points his opponent's starters scored in it): ${mgrs.map(n => `${n} ${sg(swing[n] || 0)}${g.mg[n] && g.mg[n].opp ? ' vs ' + g.mg[n].opp : ''}`).join('; ')}`,
        g.bench.length ? `BIG SCORERS LEFT ON THE BENCH:\n${g.bench.map(r => `${r.mgr} had ${r.name} (${r.pos}, ${r.team}) on the bench; he scored ${f1(r.pts)}${r.startedInstead != null ? `, while the weakest starter he could have replaced scored ${f1(r.startedInstead)}` : ''}`).join('\n')}` : 'BENCH: nobody on a bench scored big in this game.',
        `MATCHUP CONTEXT THIS WEEK (points so far include this game):\n${mgrs.map(n => { const m = g.mg[n]; return m ? `${n} vs ${m.opp}: ${f1(m.cur)} to ${f1(m.oppCur)} so far${m.proj != null ? `, Sleeper projects ${n} to finish at ${f1(m.proj)}` : ''}` : n; }).join('\n')}`].join('\n\n');
      let post = null, err = '';
      for (let tr = 0; tr < 3 && !post; tr++) {
        try {
          const x = jsonObj(await claudeText(WLSYSTEM, `Write the Primetime Winners and Losers post.\n\n${facts}` + (all.length ? `\n\nRECENT PICTURE SCENES ALREADY USED (make this post's "scene" clearly different in setting, props and action, so the pictures never feel repeated):\n${all.slice(0, 6).map(x => '- ' + String(x.scene || '').slice(0, 200)).join('\n')}` : '') + (err ? `\n\nYour previous answer was rejected: ${err}. Fix that and return the JSON object again.` : '')));
          const body = String(x.body || '').replace(/\*\*/g, '').trim(), w = body.split(/\s+/).length;
          if (!x.head || w < 950 || w > 1250) throw new Error(`the post is ${w} words, wanted 1,000 to 1,080`);
          if (body.split(/\n\s*\n/).length < 9) throw new Error('needs 11 to 14 paragraphs, separated by blank lines');
          if (typeof x.scene !== 'string' || x.scene.length < 20) throw new Error('missing scene');
          post = { head: String(x.head).trim(), body, scene: x.scene.trim(), gist: String(x.gist || '').trim().split(/\s+/).slice(0, 80).join(' ') };
        } catch (e) { err = e.message; console.warn('winners draft attempt', tr + 1, 'failed:', err.slice(0, 140)); }
      }
      if (!post) throw new Error('no valid post after 3 attempts: ' + err);
      try { // a second pass checks every number against the facts
        const r = jsonObj(await claudeText(WLCHECK, `FACTS:\n${facts}\n\nDRAFT:\nHeadline: ${post.head}\n\n${post.body}\n\nScene idea: ${post.scene}\nGist: ${post.gist}`));
        const body = String(r.body || '').replace(/\*\*/g, '').trim(), w = body.split(/\s+/).length;
        if (r.head && w >= 950 && w <= 1250 && body.split(/\n\s*\n/).length >= 9) { post = { head: String(r.head).trim(), body, scene: String(r.scene || post.scene).trim(), gist: String(r.gist || post.gist).trim().split(/\s+/).slice(0, 80).join(' ') }; console.log('checked the winners post: ' + String(r.changes || 'none').slice(0, 160)); }
      } catch (e) { console.warn('winners fact check skipped, keeping the draft:', e.message.slice(0, 120)); }
      const caps = { head: post.head, body: post.body, key }; await winnersCaptions(caps);
      let win = win0, lose = lose0;
      // The picture must show the managers the headline names. If the headline names someone other than the computed winner or loser, the named managers take the roles by their swing.
      const named = ranked.map(x => x[0]).filter(n => new RegExp('\\b' + n.replace(/[^\w]/g, '') + '\\b', 'i').test(post.head)).sort((a, b) => post.head.search(new RegExp('\\b' + a + '\\b', 'i')) - post.head.search(new RegExp('\\b' + b + '\\b', 'i')));
      if (named.length && named.some(n => n !== win0 && n !== lose0)) {
        const sw = n => (ranked.find(x => x[0] === n) || [n, 0])[1], two = named.slice(0, 2).sort((a, b) => sw(b) - sw(a));
        if (two.length === 2) { win = two[0]; lose = two[1]; } else if (sw(two[0]) >= 0) { win = two[0]; lose = null; } else { win = null; lose = two[0]; }
        console.log('Winners picture follows the headline:', JSON.stringify({ win, lose }), '| headline:', post.head);
      }
      let file = '';
      if (process.env.OPENAI_API_KEY) {
        try {
          file = await winnersPicture(post.scene, win, lose, all.length + 1, all.length % 3, `posters/winners-${key.replace(/[^a-z0-9-]/gi, '-')}.jpg`);
        } catch (e) { console.warn('winners picture skipped:', e.message.slice(0, 150)); }
      }
      const managers = [win, lose].filter(Boolean).length ? [win, lose].filter(Boolean) : (ranked.length > 1 ? [ranked[0][0], ranked[ranked.length - 1][0]] : ranked.map(x => x[0]));
      all.unshift({ key, season: String(g.season), week: g.week, tag: 'Winners & Losers', game: g.games.map(x => `${x.away.name} at ${x.home.name}`).join('; '), head: post.head, body: post.body, gist: post.gist, scene: post.scene, file, managers, ig: caps.ig || '', teaser: caps.teaser || '', date: new Date(Date.now() - 60000).toISOString() });
      fs.writeFileSync('winners.json', JSON.stringify(all, null, 1) + '\n'); console.log('wrote the winners and losers post for ' + key);
    } catch (e) { console.warn('winners post skipped for', key, ':', e.message.slice(0, 200)); }
  }
}
// ---- Monday Morning Outlook: early Monday, where every matchup stands with players still to play and what has to happen in the Monday night game. About 700 words, with an AI picture. Saved in winners.json (tag "Monday Outlook"). ----
const MONDAYSYSTEM = `You write ONE live-blog post for the website of a fantasy football league called "The Return of the Fellowship" (Lord of the Rings theme): the MONDAY MORNING OUTLOOK, published early Monday morning. It explains where each league matchup stands going into the Monday night game and what has to happen for each manager to win.
Rules:
- Return ONLY one JSON object, no commentary, no code fences: {"head":"punchy headline","body":"paragraph one\\n\\nparagraph two","scene":"one or two sentences describing a picture","managers":["First name","First name"],"gist":"up to 60 words with the key facts"}.
- "managers" lists the two managers the headline and the picture are about, as the first names given in the FACTS, spelled exactly. If the headline names two managers, they are those two. The picture shows exactly these two.
- The body is 680 to 740 words (never under 640), 8 to 11 paragraphs, no bullet lists, no bold, no section labels.
- Open with the Monday night game or games (teams, kickoff, channel) and how many league matchups still hang on them. Then go matchup by matchup through the ones that are still alive: who leads, by how much, which players each manager still has left to play (names, positions and Sleeper projections are in the FACTS), and what has to happen: for the trailing manager, how many points the remaining players must score and whether the Sleeper projections cover it; for the leader, how safe the lead is. Say plainly when a matchup is already decided because the trailing manager has nobody left to play. Give the closest or highest-stakes matchup (playoffs, Toilet Bowl, championship, rivalry) the most space. In the Toilet Bowl everyone is trying to WIN: the loser of a Toilet Bowl game moves toward the punishment, so the trailing manager there is the one in danger.
- Use ONLY the numbers in the FACTS. Never invent a score, a projection, a player or a stat. Do the subtraction carefully and use the numbers as given.
- Voice: a funny, opinionated league columnist with a light Lord of the Rings flavor. Do not quote the books or films. Be savage only about fantasy decisions and fantasy results. Never joke about anyone's health, money, family or personal life. Be respectful to real NFL players. Call managers by the first names given, exactly. Do not use any league notes or personal details.
- "scene": a funny cartoon in a Middle-earth style setting at night under stadium floodlights: two nervous managers staring at a huge glowing scoreboard, with a football. No text, no letters, no logos, no real players' faces, no named movie characters.`;
const MONDAYCHECK = `You are the fact-checker and editor of ONE fantasy football post. Compare the DRAFT to the FACTS. Fix any number, name, score, margin or claim that the FACTS do not support; recompute every margin and "needs X points" statement; remove anything invented; keep the voice, the length (680 to 740 words) and the structure. Make sure no joke touches anyone's health, money, family or personal life. Return ONLY one JSON object: {"head":"...","body":"...","scene":"...","gist":"...","changes":"one sentence on what you changed, or none"}.`;
async function espnInject(page) { // the page cannot read ESPN from inside the job's browser, so read the last days of games here and hand them to the page
  const ymd = d => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }).replace(/-/g, ''), nowT = Date.now(), base = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
  const seen = new Map();
  for (const url of [base].concat([0, 1, 2, 3].map(k => `${base}?dates=${ymd(nowT - k * 86400e3)}`))) {
    try { const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; fellowship-site)', Accept: 'application/json' } }); if (res.ok) ((await res.json()).events || []).forEach(ev => seen.set(ev.id, ev)); } catch (e) { /* skip */ }
  }
  if (!seen.size) throw new Error('ESPN gave no games at all');
  return page.evaluate(j2 => { NFL = parseNfl(j2); NFL_ERR = false; return NFL.length; }, { events: Array.from(seen.values()) });
}
async function mondayStep() {
  if (!process.env.ANTHROPIC_API_KEY && !process.env.API_URL) throw new Error('ANTHROPIC_API_KEY is not set');
  const ev = await espnWeek(), today = etYmd(Date.now()), etH = t => Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: 'America/New_York' }).format(new Date(t))) % 24;
  const night = ev.filter(x => x.t && etYmd(x.t) === today && etH(x.t) >= 19 && x.state !== 'post');
  if (!night.length && process.env.GITHUB_EVENT_NAME === 'schedule') { console.log('No Monday night game still to play today: no Monday Outlook.'); return; }
  let all = []; try { all = JSON.parse(fs.readFileSync('winners.json', 'utf8')); if (!Array.isArray(all)) all = []; } catch {}
  const f = await withPage(async page => { await page.evaluate(async () => { await Promise.all([loadNfl(), loadPlayers(), loadProj()].map(p => Promise.resolve(p).catch(() => {}))); }).catch(() => {}); try { await espnInject(page); } catch (e) { console.warn('ESPN problem:', e.message.slice(0, 120)); } return page.evaluate(() => mondayFacts()); });
  const key = `outlook-${f.season}-${f.week}`;
  if (all.some(x => x.key === key) && process.env.GITHUB_EVENT_NAME === 'schedule') { console.log('The Monday Outlook is already written.'); return; }
  const alive = f.ms.filter(m => m.a.left.length || m.b.left.length);
  if (!alive.length) { console.log('Nobody in the league has a player left to play: no Monday Outlook.'); return; }
  const f1 = x => Number(x).toFixed(1), plist = L => L.length ? L.map(p => `${p.name} (${p.pos}, ${p.team}${p.slot ? ', in his ' + p.slot + ' slot' : ''}; Sleeper projection ${p.sproj == null ? 'none' : f1(p.sproj)}; ${p.live ? 'playing now' : p.label})`).join(', ') : 'nobody left to play';
  const sum = L => L.reduce((t, p) => t + (p.sproj || 0), 0);
  const line = m => { const a = m.a, b = m.b, lead = a.cur >= b.cur ? a : b, tr = lead === a ? b : a, gap = Math.abs(a.cur - b.cur);
    return `[${m.kind}] ${a.name} ${f1(a.cur)}${a.proj != null ? ` (Sleeper projects a final of ${f1(a.proj)})` : ''} vs ${b.name} ${f1(b.cur)}${b.proj != null ? ` (Sleeper projects a final of ${f1(b.proj)})` : ''}. ${gap === 0 ? 'Tied right now.' : `${lead.name} leads by ${f1(gap)}.`}\n  ${a.name}'s players left: ${plist(a.left)}${a.left.length ? ` (their projections add up to ${f1(sum(a.left))})` : ''}\n  ${b.name}'s players left: ${plist(b.left)}${b.left.length ? ` (their projections add up to ${f1(sum(b.left))})` : ''}\n  ${tr.left.length ? `${tr.name} trails and needs more than ${f1(gap + sum(lead.left))} from his remaining players if ${lead.name}'s remaining players hit their projections, or more than ${f1(gap)} if they score nothing.` : `${tr.name} trails with nobody left to play, so this matchup is decided unless ${lead.name} somehow loses points.`}`; };
  const done = f.ms.filter(m => !m.a.left.length && !m.b.left.length).map(m => `${m.a.name} ${f1(m.a.cur)} vs ${m.b.name} ${f1(m.b.cur)}: nobody has a player left, so it is decided`);
  const games = f.games.filter(g => g.state !== 'post').map(g => `${g.away} at ${g.home}, ${g.when}${g.tv ? ' on ' + g.tv : ''}${g.state === 'in' ? ' (in progress)' : ''}`);
  const facts = `MONDAY MORNING OUTLOOK. Season ${f.season}, Week ${f.week}.\n\nNFL GAMES STILL TO PLAY THIS WEEK: ${games.join('; ') || 'only the Monday night game'}.\n\nMATCHUPS WITH PLAYERS STILL TO PLAY:\n${alive.map(line).join('\n\n')}\n\nMATCHUPS ALREADY DECIDED: ${done.join('; ') || 'none'}.`;
  let post = null, err = '';
  for (let tr = 0; tr < 3 && !post; tr++) {
    try {
      const x = jsonObj(await claudeText(MONDAYSYSTEM, `Write the Monday Morning Outlook.\n\n${facts}` + (err ? `\n\nYour previous answer was rejected: ${err}. Fix that and return the JSON object again.` : '')));
      const body = String(x.body || '').replace(/\*\*/g, '').trim(), w = body.split(/\s+/).length;
      if (!x.head || w < 640 || w > 820) throw new Error(`the post is ${w} words, wanted 680 to 740`);
      if (body.split(/\n\s*\n/).length < 7) throw new Error('needs 8 to 11 paragraphs, separated by blank lines');
      if (typeof x.scene !== 'string' || x.scene.length < 20) throw new Error('missing scene');
      post = { head: String(x.head).trim(), body, scene: x.scene.trim(), managers: Array.isArray(x.managers) ? x.managers.map(String) : [], gist: String(x.gist || '').trim().split(/\s+/).slice(0, 70).join(' ') };
    } catch (e) { err = e.message; console.warn('monday draft attempt', tr + 1, 'failed:', err.slice(0, 140)); }
  }
  if (!post) throw new Error('no valid Monday Outlook after 3 attempts: ' + err);
  try {
    const r = jsonObj(await claudeText(MONDAYCHECK, `FACTS:\n${facts}\n\nDRAFT:\nHeadline: ${post.head}\n\n${post.body}\n\nScene idea: ${post.scene}\nGist: ${post.gist}`));
    const body = String(r.body || '').replace(/\*\*/g, '').trim(), w = body.split(/\s+/).length;
    if (r.head && w >= 640 && w <= 820 && body.split(/\n\s*\n/).length >= 7) { post = { head: String(r.head).trim(), body, scene: String(r.scene || post.scene).trim(), managers: Array.isArray(r.managers) ? r.managers.map(String) : post.managers, gist: String(r.gist || post.gist).trim().split(/\s+/).slice(0, 70).join(' ') }; console.log('checked the Monday Outlook: ' + String(r.changes || 'none').slice(0, 160)); }
  } catch (e) { console.warn('Monday Outlook fact check skipped, keeping the draft:', e.message.slice(0, 120)); }
  // The picture must show the managers the headline is about. Priority: the managers named in the headline, then the two the writer listed, then the closest matchup.
  const close = alive.slice().sort((a, b) => Math.abs(a.a.cur - a.b.cur) - Math.abs(b.a.cur - b.b.cur))[0];
  const known = [...new Set(f.ms.flatMap(m => [m.a.name, m.b.name]))];
  const inHead = known.map(n => ({ n, i: post.head.search(new RegExp('\\b' + n.replace(/[^\w]/g, '') + '\\b', 'i')) })).filter(x => x.i >= 0).sort((a, b) => a.i - b.i).map(x => x.n);
  const listed = (post.managers || []).map(x => known.find(n => n.toLowerCase() === String(x).trim().toLowerCase())).filter(Boolean);
  const foe = n => { const m = f.ms.find(m => m.a.name === n || m.b.name === n); return m ? (m.a.name === n ? m.b.name : m.a.name) : null; };
  let mgrs = inHead.length >= 2 ? inHead.slice(0, 2) : inHead.length === 1 ? [inHead[0], listed.find(n => n !== inHead[0]) || foe(inHead[0])] : listed.length >= 2 ? listed.slice(0, 2) : [close.a.name, close.b.name];
  mgrs = mgrs.filter(Boolean); if (mgrs.length < 2) mgrs = [close.a.name, close.b.name];
  console.log('Monday Outlook picture managers:', mgrs.join(' and '), '| headline:', post.head);
  const caps = { head: post.head, body: post.body, key }; await winnersCaptions(caps);
  let file = '';
  if (process.env.OPENAI_API_KEY) {
    try {
      const refs = mgrs.map(n => [n, costumeRef(n)]).filter(x => x[1]);
      const scene = post.scene + (refs.length ? ' Show exactly these ' + refs.length + ' people and nobody else: ' + refs.map((x, i) => `${x[0]} (the costumed character in attached picture ${i + 1}, keep that character\'s face and costume)`).join(' and ') + '.' : '');
      const png = await makeImage(scene + ' ' + styleFor(all.length + 5, 2), refs.map(x => x[1]));
      fs.mkdirSync('posters', { recursive: true }); file = `posters/${key}.jpg`; toJpg(png, file, 1400); console.log('made', file);
    } catch (e) { console.warn('Monday Outlook picture skipped:', e.message.slice(0, 150)); }
  }
  all = all.filter(x => x.key !== key);
  all.unshift({ key, season: String(f.season), week: f.week, tag: 'Monday Outlook', game: '', head: post.head, body: post.body, gist: post.gist, scene: post.scene, file, managers: mgrs, ig: caps.ig || '', teaser: caps.teaser || '', date: new Date(Date.now() - 60000).toISOString() });
  fs.writeFileSync('winners.json', JSON.stringify(all, null, 1) + '\n'); console.log(`wrote the Monday Outlook for ${key}: ${post.body.split(/\s+/).length} words`);
}
// ---- Big Game card backgrounds: made ONCE (draft = bigcards) and reused every year. A disgusting swamp for the Toilet Bowl final and a royal treasure hall for the championship; no people, so the page puts the managers' costumed characters on top. ----
const BIGCARD_ART = {
  toilet: [
    'a revolting, filthy, grotesque but funny cartoon fantasy swamp sewer arena: giant overflowing cartoon toilets spewing green slime, bubbling brown-green sludge pools, thick slime dripping from rotten wooden beams, swarms of flies, mouldy dungeon walls with cracked tiles, floating sickly bubbles, a sickly yellow-green glow, murky and disgusting, with a few dead-marsh reeds and a dented golf caddie bag half sunk in the muck',
    'a disgusting fantasy troll-cave bathroom: a mountain of dirty plungers, clogged pipes gushing green sludge, mouldy cracked porcelain toilets overflowing with glowing toxic slime, stinky green fumes curling upward, buzzing flies, grimy dripping stalactites and a swamp of bubbling mud below, sickly green and brown lighting, gross but cartoonish and funny'
  ],
  crown: [
    'an opulent, elegant royal throne hall in a golden fantasy kingdom: towering marble and gold columns, rich crimson and purple velvet drapes, mountains of shining gold coins and overflowing jewel-filled treasure chests, jewelled chandeliers, tall arched windows showing a glittering kingdom of white towers on the hills, a glowing golden crown hovering above, rich and beautiful, regal and wealthy',
    'a royal golden balcony overlooking a shining fantasy kingdom at sunset: gleaming gold coins cascading in heaps, jewelled goblets and treasure chests, purple and gold banners, ornate marble arches, fireworks of golden sparkles over distant castle towers, a radiant golden crown above, luxurious, elegant and magical'
  ]
};
async function bigcardsStep() {
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not set');
  const only = (process.env.ONLY || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
  fs.mkdirSync('bigcards', { recursive: true });
  for (const [name, scenes] of Object.entries(BIGCARD_ART)) {
    for (let i = 0; i < scenes.length; i++) {
      const file = `bigcards/${name}-${i + 1}.jpg`;
      if (only.length ? !only.some(o => name.includes(o)) : fs.existsSync(file)) continue;
      try {
        const prompt = `A wide painterly fantasy banner: ${scenes[i]}. Rich storybook illustration style with a medieval high-fantasy mood. Wide horizontal composition with the main detail near the left and right edges and a calmer, darker middle, so that two characters and text can be placed over the centre. Vivid, saturated, high-contrast, richly detailed. No people, no characters, no creatures with faces, no text, no letters, no numbers, no logos.`;
        toJpg(await makeImage(prompt, [], '1536x1024'), file, 1400); console.log('wrote', file);
      } catch (e) { console.warn('big card picture skipped for', file, e.message.slice(0, 160)); }
    }
  }
}
async function artStep() {
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not set');
  const photos = ['tadhg', 'chandler', 'hailey', 'bryce', 'david', 'jason', 'llorente', 'jp', 'ty', 'dambro'].map(n => `${n}.jpg`).filter(f => fs.existsSync(f));
  const banner = `A grand, epic, painterly fantasy panorama inspired by Middle-earth at golden dusk. A towering misty waterfall pours into a river valley between misty mountains. A huge glowing golden ring of light hovers above the waterfall. On a rock in the foreground a pale, wiry, bug-eyed cave creature (an original unnamed creature, not a movie character) crouches and reaches hungrily toward the glowing ring. On the river road below, a company of ten adventurers walks together in costume: a hooded grey wizard with a staff (generic, not a specific film character), an archer in green, a stout bearded dwarf with an axe, a swordsman in a travelling cloak, small barefoot travelers, a bard, a knight and others. The ${photos.length} people in the attached photos are those adventurers: draw each as a funny, friendly caricature that clearly keeps their real face, hairstyle and features, placed on a costumed fantasy body. Large enough that faces are recognisable, warm family-friendly humour. Keep the upper third of the picture as calm sky and mountains so a title can sit on top. No text, no letters, no logos. Wide landscape composition.`;
  const back = 'A dark, moody, atmospheric painterly fantasy backdrop inspired by Middle-earth: an ancient mossy forest with twisting roots and stone ruins, river mist, a distant waterfall, faint golden glints of light. Deep green and gold tones, soft vignette, low contrast so it works behind a website. No people, no faces, no creatures, no text, no letters, no logos. Wide landscape composition.';
  toJpg(await makeImage(banner, photos), 'banner.jpg', 1800); console.log('wrote banner.jpg');
  toJpg(await makeImage(back, []), 'backdrop.jpg', 1600); console.log('wrote backdrop.jpg');
}
// Cuts each manager's costumed figure out of the finished banner.jpg into chars/<name>.jpg (run once after the art run, and again only if banner.jpg is redrawn).
// Boxes are [name, width, height, left, top] on the 1536x1024 banner.
let CROP_PAGE = null;
async function cropWithBrowser(n, w, h, x, y) {
  if (!CROP_PAGE) { CROP_PAGE = { browser: await chromium.launch() }; CROP_PAGE.page = await CROP_PAGE.browser.newPage(); }
  const src = 'data:image/jpeg;base64,' + fs.readFileSync('banner.jpg').toString('base64');
  const url = await CROP_PAGE.page.evaluate(async ([src, w, h, x, y]) => { const im = new Image(); await new Promise((ok, no) => { im.onload = ok; im.onerror = () => no(new Error('banner.jpg could not be read')); im.src = src; }); const k = Math.min(1, 900 / h), c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k); c.getContext('2d').drawImage(im, x, y, w, h, 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', 0.88); }, [src, w, h, x, y]);
  fs.writeFileSync(`chars/${n}.jpg`, Buffer.from(url.split(',')[1], 'base64'));
}
async function charsStep() {
  if (!fs.existsSync('banner.jpg')) throw new Error('banner.jpg is missing: run draft = art first');
  const BOXES = [
    ['tadhg', 324, 719, 0, 305],
    ['chandler', 297, 560, 242, 464],
    ['hailey', 231, 461, 400, 361],
    ['bryce', 246, 560, 528, 464],
    ['david', 277, 622, 697, 402],
    ['jason', 195, 527, 815, 367],
    ['llorente', 204, 560, 923, 464],
    ['jp', 215, 537, 1076, 459],
    ['ty', 169, 517, 1225, 484],
    ['dambro', 188, 492, 1348, 474]
  ];
  fs.mkdirSync('chars', { recursive: true });
  for (const [n, w, h, x, y] of BOXES) {
    try { const args = ['banner.jpg', '-crop', `${w}x${h}+${x}+${y}`, '+repage', '-resize', 'x900>', '-quality', '88', `chars/${n}.jpg`]; try { execFileSync('convert', args); } catch { execFileSync('magick', args); } }
    catch (e) { await cropWithBrowser(n, w, h, x, y); } // no ImageMagick: use the browser that is already installed for the job
    console.log('cut', n);
  }
  if (CROP_PAGE) await CROP_PAGE.browser.close();
}
// Posts to a Discord channel so it can be copied into the group chat. Needs the DISCORD_WEBHOOK secret.
const siteUrl = () => { const repo = process.env.GITHUB_REPOSITORY || ''; return process.env.SITE_URL || (repo ? `https://${repo.split('/')[0]}.github.io/${repo.split('/')[1]}/` : ''); };
/* Share pages: a tiny page per post with a picture, so a pasted link (iMessage, Discord and so on) shows that post's graphic and headline instead of the site banner. Opening the link goes straight to the post. Written into the s/ folder; never deleted, so old links keep working. */
const shareSlug = k => String(k).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
async function sharePages() {
  try {
    const base = siteUrl(); if (!base) { console.log('share pages skipped: no site address'); return; }
    const posts = await withPage(page => page.evaluate(() => buildPosts().filter(p => p.key && p.img).map(p => { const m = String(p.img).match(/src="([^"]+)"/); return { key: p.key, src: m ? m[1].replace(/&amp;/g, '&') : '', title: plainText(p.hook || p.head).replace(/\s+/g, ' ').trim(), tag: p.tag || '', desc: plainText(p.ig || p.story || '').replace(/\s+/g, ' ').trim().slice(0, 190) }; })), '?preview');
    const esc = t => String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    fs.mkdirSync('s', { recursive: true }); let n = 0;
    for (const p of posts) {
      if (!p.src || /^data:/.test(p.src)) continue;
      const img = new URL(p.src, base).href, page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(p.title)}</title><meta name="viewport" content="width=device-width,initial-scale=1">
<meta property="og:type" content="article"><meta property="og:site_name" content="The Return of the Fellowship"><meta property="og:title" content="${esc(p.title)}"><meta property="og:description" content="${esc(p.desc)}"><meta property="og:image" content="${esc(img)}"><meta property="og:url" content="${esc(new URL('s/' + shareSlug(p.key) + '.html', base).href)}">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(p.title)}"><meta name="twitter:description" content="${esc(p.desc)}"><meta name="twitter:image" content="${esc(img)}">
<meta http-equiv="refresh" content="0;url=../index.html#post=${encodeURIComponent(p.key)}"><script>location.replace('../index.html#post=${encodeURIComponent(p.key)}');</script></head><body><p><a href="../index.html#post=${encodeURIComponent(p.key)}">${esc(p.title)}</a></p></body></html>
`;
      const file = path.join('s', shareSlug(p.key) + '.html'); let old = ''; try { old = fs.readFileSync(file, 'utf8'); } catch {}
      if (old !== page) { fs.writeFileSync(file, page); n++; }
    }
    console.log(`share pages: ${posts.length} posts with a picture, ${n} written or updated`);
  } catch (e) { console.warn('share pages skipped:', String(e.message || e).slice(0, 160)); }
}
async function discordSend(text, imgFile) {
  const hook = process.env.DISCORD_WEBHOOK; if (!hook) return 0;
  const chunks = []; let cur = '';
  text.split(/\n\s*\n/).forEach(p => { while (p.length > 1900) { if (cur) { chunks.push(cur); cur = ''; } chunks.push(p.slice(0, 1900)); p = p.slice(1900); } if (cur && (cur + '\n\n' + p).length > 1900) { chunks.push(cur); cur = p; } else cur = cur ? cur + '\n\n' + p : p; });
  if (cur) chunks.push(cur);
  let img = null; try { if (imgFile && fs.existsSync(imgFile)) img = { name: path.basename(imgFile), buf: fs.readFileSync(imgFile) }; } catch {}
  for (let i = 0; i < chunks.length; i++) {
    let res;
    if (i === 0 && img) { const fd = new FormData(); fd.append('payload_json', JSON.stringify({ content: chunks[i] })); fd.append('files[0]', new Blob([img.buf], { type: 'image/png' }), img.name); res = await fetch(hook + '?wait=true', { method: 'POST', body: fd }); }
    else res = await fetch(hook + '?wait=true', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: chunks[i] }) });
    if (!res.ok) throw new Error('Discord said ' + res.status + ' ' + (await res.text()).slice(0, 150));
  }
  return chunks.length;
}
export async function discordStep(story, kind = 'recap') {
  if (!process.env.DISCORD_WEBHOOK || !story || process.env.RECAP === 'no') return;
  const site = siteUrl();
  const text = `**${story.head}**\n\n${String(story.body).replace(/\*\*/g, '').trim()}${site ? `\n\nRead it on the site: ${site}#${kind === 'champion' ? 'champion' : 'recap'}` : ''}`;
  let imgFile = null; try { const l = JSON.parse(fs.readFileSync('posters.json', 'utf8')), r = Array.isArray(l) && l.find(x => x.kind === kind); if (r) imgFile = r.file; } catch {}
  console.log(`sent the ${kind === 'champion' ? 'champion post' : 'recap'} to Discord in ${await discordSend(text, imgFile)} message(s)`);
}
// The Comic Desk picture, with a link straight to its post. Only sent when a new picture was made this run.
export async function discordComicStep(c) {
  if (!process.env.DISCORD_WEBHOOK || !c || process.env.RECAP === 'no') return;
  const site = siteUrl();
  const text = `**Comic Desk: ${c.head}**\n\n${String(c.caption || '').trim()}${site ? `\n\nSee it on the site: ${site}#comic` : ''}`;
  console.log(`sent the Comic Desk post to Discord in ${await discordSend(text, c.file)} message(s)`);
}

// One full-figure costumed portrait per manager (draft = portraits). Set ONLY=name (for example ONLY=ty) to redo a single manager.
const COSTUMES = {
  tadhg: 'a wise old grey wizard: grey robes, a pointed grey hat, a long wooden staff with a glowing tip (generic, not a specific film character)',
  chandler: 'a stout dwarf warrior with a big battle axe, fur-trimmed leather armor and a braided beard, keeping the sunglasses from the photo',
  hailey: 'an elven archer in a green hooded cloak with a long bow and a quiver of arrows',
  bryce: 'a cheerful small traveler (a hobbit-like adventurer) in a green cloak and brown waistcoat, barefoot, keeping the headphones from the photo around the neck',
  david: 'a rugged ranger in a long brown cloak with a sword at the hip',
  jason: 'a noble knight in shining silver armor with a blue cloak and a sword',
  llorente: 'a small traveler (a hobbit-like adventurer) in a green cloak and leather vest, barefoot, holding a walking stick',
  jp: 'a merry travelling bard in a purple vest and puffy white shirt playing a wooden lute, keeping the backwards cap from the photo',
  ty: 'a curly-haired small traveler (a hobbit-like adventurer) in a green cloak, barefoot and cheerful',
  dambro: 'a stout, grinning small adventurer (hobbit-like) in a brown cloak and leather waistcoat, barefoot'
};
// Cut-out: the picture is drawn on a flat bright-green screen; this removes the green that touches the edges (so green cloaks stay) and returns a transparent PNG trimmed to the figure, plus a JPG with the figure on a soft misty-gold background for the round avatars.
export async function keyOut(pngBuf) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const r = await page.evaluate(async b64 => {
      const img = new Image(); await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = 'data:image/png;base64,' + b64; });
      const W = img.naturalWidth, H = img.naturalHeight, c = document.createElement('canvas'); c.width = W; c.height = H;
      const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0);
      const d = x.getImageData(0, 0, W, H), p = d.data, dist = i => Math.hypot(p[i], p[i + 1] - 255, p[i + 2]);
      const seen = new Uint8Array(W * H), stack = [];
      const push = (px, py) => { if (px < 0 || py < 0 || px >= W || py >= H) return; const k = py * W + px; if (seen[k]) return; if (dist(k * 4) > 150) return; seen[k] = 1; stack.push(k); };
      for (let i = 0; i < W; i++) { push(i, 0); push(i, H - 1); } for (let j = 0; j < H; j++) { push(0, j); push(W - 1, j); }
      while (stack.length) { const k = stack.pop(), px = k % W, py = (k - px) / W; push(px + 1, py); push(px - 1, py); push(px, py + 1); push(px, py - 1); }
      // soft edge: pixels next to the background fade by how green they are, and green spill is pulled back to the other colours
      let x0 = W, y0 = H, x1 = 0, y1 = 0;
      for (let k = 0; k < W * H; k++) {
        const i = k * 4;
        if (seen[k]) { const dd = dist(i); p[i + 3] = dd < 60 ? 0 : Math.round(255 * Math.min(1, (dd - 60) / 90)); }
        else { let near = false; const px = k % W, py = (k - px) / W; for (let dy = -2; dy <= 2 && !near; dy++) for (let dx = -2; dx <= 2; dx++) { const qx = px + dx, qy = py + dy; if (qx >= 0 && qy >= 0 && qx < W && qy < H && seen[qy * W + qx]) { near = true; break; } }
          if (near) { const m = Math.max(p[i], p[i + 2]); if (p[i + 1] > m) p[i + 1] = m; } }
        if (p[i + 3] > 40) { const px = k % W, py = (k - px) / W; if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py; }
      }
      x.putImageData(d, 0, 0);
      if (x1 <= x0 || y1 <= y0) throw new Error('nothing left after removing the background');
      const cw = x1 - x0 + 1, ch = y1 - y0 + 1, sc = Math.min(1, 900 / ch), o = document.createElement('canvas'); o.width = Math.round(cw * sc); o.height = Math.round(ch * sc);
      o.getContext('2d').drawImage(c, x0, y0, cw, ch, 0, 0, o.width, o.height);
      // avatar picture: the figure standing on a misty gold background, full original frame
      const j = document.createElement('canvas'); j.width = 700; j.height = 1050; const jx = j.getContext('2d'), g = jx.createLinearGradient(0, 0, 0, 1050);
      g.addColorStop(0, '#d9c58a'); g.addColorStop(.55, '#9a8450'); g.addColorStop(1, '#4a3d22'); jx.fillStyle = g; jx.fillRect(0, 0, 700, 1050);
      const fs_ = Math.min(660 / o.width, 1000 / o.height); jx.drawImage(o, (700 - o.width * fs_) / 2, 1030 - o.height * fs_, o.width * fs_, o.height * fs_);
      return { png: o.toDataURL('image/png').split(',')[1], jpg: j.toDataURL('image/jpeg', 0.9).split(',')[1], w: o.width, h: o.height };
    }, pngBuf.toString('base64'));
    return { png: Buffer.from(r.png, 'base64'), jpg: Buffer.from(r.jpg, 'base64') };
  } finally { await browser.close(); }
}
// Riches and rags: for the playoff bracket boxes each manager gets two extra 3D-style standees: a lavish royal one (champion box) and a tattered, slimy one (Toilet Bowl box). Only the managers still in the running are made (the page says who), and files that exist are skipped, so reruns are cheap. ONLY=name redoes one.
async function figureNeeds() {
  const html = fs.readFileSync('index.html');
  const srv = http.createServer((q, r) => { const js = /^\/(stories|snapshots|predictions|injuries|posters|writeups|draft-order|draftposts|draftextra|matchup-notes|winners)\.json/.test(q.url); r.setHeader('Content-Type', js ? 'application/json' : 'text/html'); r.end(js ? '[]' : html); });
  await new Promise(ok => srv.listen(0, ok));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`http://localhost:${srv.address().port}/`);
    await page.waitForFunction(() => typeof SEASON_RESULTS !== 'undefined' && SEASON_RESULTS[SEASON] && liveWeek > 0, null, { timeout: 120000 });
    await page.waitForTimeout(6000);
    return await page.evaluate(() => (typeof FIG_NEED !== 'undefined' ? FIG_NEED : null));
  } finally { await browser.close(); srv.close(); }
}
async function standeesStep() {
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not set');
  const only = (process.env.ONLY || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
  let need = null; if (!only.length) { try { need = await figureNeeds(); } catch (e) { console.warn('could not ask the page who is in the running:', e.message.slice(0, 120)); } }
  const all = Object.keys(COSTUMES), pick = k => only.length ? all.filter(n => only.includes(n)) : need && need[k] && need[k].length ? need[k].map(x => String(x).toLowerCase()).filter(n => all.includes(n)) : all;
  const jobs = [['royal', pick('royal')], ['rags', pick('rags')]];
  const oldQ = process.env.IMAGE_QUALITY; process.env.IMAGE_QUALITY = process.env.STANDEE_QUALITY || 'high'; // these few pictures are worth the better quality
  try {
    for (const [kind, names] of jobs) {
      fs.mkdirSync('portraits/' + kind, { recursive: true });
      for (const n of names) {
        const ph = `${n}.jpg`, out = `portraits/${kind}/${n}.png`;
        if (!fs.existsSync(ph)) { console.warn('no photo for', n); continue; }
        if (fs.existsSync(out) && !only.length) { console.log('already have', out); continue; }
        const base = `High-quality, highly detailed stylized 3D-rendered collectible character figure (glossy animated-movie look, soft studio lighting, rich materials and textures), inspired by Middle-earth, a funny friendly caricature. The person in the attached photo is ${COSTUMES[n]}. Keep their real face, hairstyle and features clearly recognisable. Full figure from head to feet, in a lively mid-stride walking pose, head in the upper quarter of the picture with a little space above it. `;
        const look = kind === 'royal'
          ? `RICHES: this character has become fabulously wealthy and royal. Upgrade the costume into lavish regal finery: a jeweled golden crown or circlet, deep purple and crimson velvet, gold embroidery and trim, a flowing ermine-trimmed cape, glittering rings and gold chains, polished gold armor details, a proud triumphant smile, maybe holding a gold goblet or a gleaming scepter. Everything gleams and sparkles.`
          : `RAGS: this character has hit rock bottom and is the Toilet Bowl loser. Make the costume pitiful and gross: torn, patched, muddy rags, bare dirty feet, green slime dripping from the clothes and hair, a battered cap, a soggy dejected expression, holding a toilet plunger like a walking staff. Comically disgusting but family friendly.`;
        const prompt = base + look + ' The ENTIRE background must be one perfectly flat, solid, bright pure green (#00FF00) with nothing else on it: no ground, no shadow, no gradient, no scenery, no props floating, and no green in the costume except slime in the rags version. No text, no letters, no logos.';
        try { const raw = await makeImage(prompt, [ph], '1024x1536'); const k = await keyOut(raw); fs.writeFileSync(out, k.png); console.log('made', out); }
        catch (e) { console.warn('standee skipped for', kind, n, e.message.slice(0, 200)); }
      }
    }
  } finally { if (oldQ === undefined) delete process.env.IMAGE_QUALITY; else process.env.IMAGE_QUALITY = oldQ; }
}
async function portraitsStep() {
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not set');
  fs.mkdirSync('portraits', { recursive: true });
  const only = (process.env.ONLY || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
  for (const [n, costume] of Object.entries(COSTUMES)) {
    if (only.length && !only.includes(n)) continue;
    const ph = `${n}.jpg`; if (!fs.existsSync(ph)) { console.warn('no photo for', n); continue; }
    const prompt = `Painterly fantasy character portrait inspired by Middle-earth, in the style of a funny, friendly caricature. The person in the attached photo is ${costume}. Keep their real face, hairstyle and features clearly recognisable. Full figure from head to feet, standing and facing the viewer, with the head in the upper quarter of the picture and a little empty space above the head. Draw them as a die-cut standing figure with a rich painterly look and a clear crisp outline. The ENTIRE background must be one perfectly flat, solid, bright pure green (#00FF00) with nothing else on it: no ground, no shadow, no gradient, no scenery, no props floating, and no green anywhere in the costume. Warm painterly colors, family friendly. No text, no letters, no logos.`;
    try {
      const raw = await makeImage(prompt, [ph], '1024x1536');
      try { const k = await keyOut(raw); fs.writeFileSync(`portraits/${n}.png`, k.png); fs.writeFileSync(`portraits/${n}.jpg`, k.jpg); console.log('made portraits/' + n + '.png (cut-out) and .jpg'); }
      catch (e2) { console.warn('cut-out failed for', n, e2.message.slice(0, 150), '- saving the plain picture'); toJpg(raw, `portraits/${n}.jpg`, 900); }
    }
    catch (e) { console.warn('portrait skipped for', n, e.message.slice(0, 200)); }
  }
}
// ---- After the championship: only two posts, a Champion tribute and the Season Recap, both written by Claude, fact-checked by a second pass, and each with its own picture ----
const CSYSTEM = `You write ONE tribute post for the website of a fantasy football league called "The Return of the Fellowship" (Lord of the Rings theme): a celebration of the league champion of the season that just ended.
Rules:
- Return ONLY one JSON object, no commentary, no code fences: {"head":"headline","body":"paragraph one\\n\\nparagraph two","scene":"..."}.
- The body is 1,000 to 1,080 words, 9 to 12 paragraphs, no bullet lists, no bold, no section labels. Never write fewer than 950 words.
- Nothing but great praise for the champion: grand, warm, joyful and epic, like a legend being told. No roasting, no teasing, no backhanded compliments, no jokes at the champion's expense, no jokes about health, money struggles or family. Praise their skill, nerve and decisions.
- Cover, using ONLY the facts in the brief: the regular-season finish and record, the points scored, the road through the playoffs (seed, any bye, each opponent beaten and the scores where the brief has them), the championship game, what the title means in the league's history (say so if this is the league's first season, and the first title), and the runner-up they beat, treated with respect. Never invent scores, plays, trades or events. Double-check every number.
- Never quote lines from books or films. No emoji.
- The private background notes may be used only as a gentle, kind touch, only where it flows, never listed or repeated word for word. Leave them out if unsure.
- "scene" is one or two sentences describing a picture that celebrates the champion: ONLY the champion, alone, as a heroic, joyful cartoon caricature in a Middle-earth style scene of triumph, raising a golden ring-shaped trophy. No other people, no crowd faces, no text or lettering, no exact film characters.`;
const SRSYSTEM = `You write the end-of-season review for the website of a fantasy football league called "The Return of the Fellowship" (Lord of the Rings theme). It looks back at the WHOLE season for the WHOLE league, and every one of the ten managers gets at least a line.
Rules:
- Return ONLY one JSON object, no commentary, no code fences: {"head":"The <real year> season in review","body":"paragraph one\\n\\nparagraph two","gist":"..."}.
- The body is 1,500 to 1,580 words, 14 to 18 paragraphs, no bullet lists, no bold, no section labels. Never write fewer than 1,430 words.
- Cover, using ONLY the facts in the brief and the league memory: how the season unfolded, the champion's path and the runner-up, third place, the regular-season winner, the most points, the Toilet Bowl and who takes the punishment, the best and worst weeks, streaks, the biggest storylines, predictions from earlier stories that came true or flopped, and a line on every manager.
- Funny, warm and affectionate. Roasting fantasy performance is fine; never joke about health, money struggles or family. Never invent scores, trades or events. Never quote lines from books or films. No emoji.
- The private background notes may be used only as a light quip, only where it is funny and flows, never listed or repeated word for word.
- "gist": up to 150 words, rich in facts, because it is how the league remembers this season next year.`;
const finalReviewSystem = kind => `You are the fact-checking editor for the blog of a fantasy football league called "The Return of the Fellowship" (Lord of the Rings theme). You get the LEAGUE BRIEF (the only source of facts) and a draft ${kind === 'champion' ? 'tribute post for the league champion' : 'end-of-season review of the whole league'}. Check it and return the final version.
Check and fix:
1. Every name, number, score, record, seed, opponent and history claim must be in the brief or league memory and correct. Fix or remove anything wrong or unsupported. Never add a fact that is not in the brief.
2. No jokes about health, money struggles or family. No quotes from books or films. Private background notes may appear only as a light touch, never word for word.
3. ${kind === 'champion' ? 'It must be nothing but great praise for the champion: remove any teasing, roasting or backhanded compliment. Make it grand, warm and vivid.' : 'It must be funny, warm and affectionate, and cover the whole league: every one of the ten managers gets at least a line. Fix flat, repetitive or confusing writing.'}
4. Length: ${kind === 'champion' ? 'between 1,000 and 1,080 words (never under 950)' : 'between 1,500 and 1,580 words (never under 1,430)'}, plain text, paragraphs separated by a blank line, no bullets, no bold.
${kind === 'champion' ? '5. Rewrite "scene" as one or two sentences describing a picture of ONLY the champion, alone, as a heroic joyful cartoon in a Middle-earth style scene of triumph that matches the final post, raising a golden ring-shaped trophy. No other people, no text, no exact film characters.' : '5. Keep "gist" accurate and up to 150 words, rich in facts.'}
Return ONLY one JSON object, no commentary, no code fences: ${kind === 'champion' ? '{"head":"headline","body":"paragraphs separated by a blank line","scene":"...","changes":"one sentence on what you fixed, or none"}' : '{"head":"headline","body":"paragraphs separated by a blank line","gist":"...","changes":"one sentence on what you fixed, or none"}'}`;
const finalCheck = (x, kind) => {
  if (!x || !x.head || typeof x.body !== 'string') throw new Error('missing head or body');
  const body = x.body.replace(/\*\*/g, '').trim(), w = body.split(/\s+/).length, min = kind === 'champion' ? 950 : 1430;
  if (w < min || w > (kind === 'champion' ? 1300 : 1900)) throw new Error(`the post is ${w} words, wanted ${kind === 'champion' ? '1,000 to 1,080' : '1,500 to 1,580'} (never under ${min})`);
  if (body.split(/\n\s*\n/).length < 4) throw new Error('needs more paragraphs, separated by blank lines');
  const out = { head: String(x.head).trim(), body };
  if (kind === 'champion') { if (typeof x.scene !== 'string' || x.scene.length < 20) throw new Error('missing scene'); out.scene = x.scene.trim(); }
  else { if (typeof x.gist !== 'string' || x.gist.length < 40) throw new Error('missing gist'); out.gist = x.gist.trim().split(/\s+/).slice(0, 150).join(' '); }
  return out;
};
async function finalPost(kind, system, ask, brief) { // 1. write, 2. a second pass checks the facts, tone and length (the draft is kept if the check fails)
  let draft = null, err = '';
  for (let t = 0; t < 3 && !draft; t++) {
    try { draft = finalCheck(jsonObj(await claudeText(system, ask + (err ? `\n\nYour previous answer was rejected: ${err}. Fix that and return the JSON object again.` : ''))), kind); }
    catch (e) { err = e.message; console.warn(`${kind} draft attempt ${t + 1} failed:`, err); }
  }
  if (!draft) throw new Error(`no valid ${kind} post after 3 attempts: ${err}`);
  err = '';
  for (let t = 0; t < 2; t++) {
    try {
      const r = jsonObj(await claudeText(finalReviewSystem(kind), `LEAGUE BRIEF:\n${brief}\n\nDRAFT:\nHeadline: ${draft.head}\n\n${draft.body}\n\n${kind === 'champion' ? 'Current scene idea: ' + draft.scene : 'Current gist: ' + draft.gist}` + (err ? `\n\nYour previous answer was rejected: ${err}. Fix that and return the JSON object again.` : '')));
      const fin = finalCheck(r, kind); console.log(`reviewed the ${kind} post: ${String(r.changes || 'none').slice(0, 200)}`); return fin;
    } catch (e) { err = e.message; console.warn(`${kind} review attempt ${t + 1} failed:`, err); }
  }
  console.warn(`the ${kind} review failed twice: keeping the first draft`);
  return draft;
}
export async function championStep(brief, season, champ, post, now = Date.now()) { // the champion's picture: only the champion
  if (!process.env.OPENAI_API_KEY) { console.log('OPENAI_API_KEY not set: skipping the champion picture'); return; }
  const key = `s${season}-champion`;
  let list = []; try { list = JSON.parse(fs.readFileSync('posters.json', 'utf8')); if (!Array.isArray(list)) list = []; } catch {}
  if (list.some(x => x.key === key)) { console.log('champion picture already made for', key); return; }
  const ph = costumeRef(champ), photos = ph ? [ph] : [];
  fs.mkdirSync('posters', { recursive: true });
  const scene = `${post.scene} The only person in the picture is ${champ}${photos.length ? ', drawn as the costumed character in the attached picture' : ''}.`;
  const png = await makeImage(scene + ' ' + styleFor(41, 3), photos), file = `posters/${key}.png`;
  fs.writeFileSync(file, png);
  list.unshift({ key, kind: 'champion', season, date: new Date(now).toISOString(), head: post.head, caption: '', facts: '', scene, file, managers: [champ] });
  fs.writeFileSync('posters.json', JSON.stringify(list.slice(0, 400), null, 1));
  console.log('made champion picture', file);
}
async function finalStep(brief, season, week) {
  const g = re => ((brief.match(re) || [])[1] || '').trim();
  const champ = g(/Champion: ([^.]+)\./), second = g(/Runner-up: ([^.]+)\./);
  if (!champ) { console.log('Season is over but no champion name in the brief: nothing to write.'); return; }
  let old = []; try { old = JSON.parse(fs.readFileSync('stories.json', 'utf8')); if (!Array.isArray(old)) old = old.stories || []; } catch {}
  const kc = `s${season}-champion`, ks = `s${season}-season-recap`, have = k => old.some(s => s.key === k && !s.retired && s.body);
  let mem = ''; try { mem = '\n\nLEAGUE MEMORY (gists of earlier stories, for callbacks):\n' + old.filter(s => /recap|season|playoffs|toilet/i.test(s.tag || '')).slice(0, 24).map(s => `${s.head}: ${s.gist || String(s.body).slice(0, 260)}`).join('\n'); } catch {}
  const fresh = [], now = Date.now();
  if (!have(kc)) {
    const p = await finalPost('champion', CSYSTEM, `Write the tribute post for the champion, ${champ}.\n\n${brief}${mem}`, brief + mem);
    fresh.push({ key: kc, tag: 'Champion', head: p.head, managers: [champ], body: p.body, gist: `${champ} won the ${season} league championship. ` + p.body.split(/\s+/).slice(0, 40).join(' '), date: new Date(now - 60000).toISOString() });
    try { await championStep(brief, season, champ, p); } catch (e) { console.warn('champion picture skipped:', e.message); }
    RECAP_STORY = fresh[fresh.length - 1];
  } else console.log('The champion post is already written.');
  const champPost = old.find(s => s.key === kc && !s.retired && s.body), champAge = champPost ? now - Date.parse(champPost.date) : 0;
  if (!have(ks) && have(kc) && champAge < 20 * 36e5) console.log('The Season Recap comes out one day after the Champion post.');
  else if (!have(ks)) {
    const p = await finalPost('season', SRSYSTEM, `Write the ${season} season review.\n\n${brief}${mem}`, brief + mem);
    fresh.push({ key: ks, tag: 'Season Recap', head: p.head, managers: [champ, second].filter(Boolean), body: p.body, gist: p.gist, date: new Date(now - 120000).toISOString() });
    try { await seasonStep(brief, season); } catch (e) { console.warn('season picture skipped:', e.message); }
  } else console.log('The season recap is already written.');
  if (fresh.length) {
    const keys = new Set(fresh.map(x => x.key));
    fs.writeFileSync('stories.json', JSON.stringify(fresh.concat(old.filter(s => !keys.has(s.key))).sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, KEEP), null, 1));
    console.log(`wrote ${fresh.length} end-of-season post(s): ` + fresh.map(x => x.tag).join(', '));
    try { await discordStep(fresh.find(x => x.tag === 'Champion') || null, 'champion'); } catch (e) { console.warn('Discord post skipped:', e.message); }
  }
  try { await writeupStep(WRITE.filter(x => x.key === 'poster-records'), (process.env.MANAGER_NOTES || '').trim(), brief); } catch (e) { console.warn('write-ups skipped:', e.message); } // the records poster stays
}
// ---- Draft day (the morning of the draft): one predictions post. The day after: ten reviews, one per manager. Both written by Claude, fact-checked by a second pass, each with its own picture. ----
const RECAPSYSTEM = `You write ONE long post for the website of a fantasy football league called "The Return of the Fellowship" (Lord of the Rings theme): the DRAFT RECAP, now that the whole draft is finished. It recalls how the draft went and which picks were good and which were bad. You are a savage, very funny league columnist.
Rules:
- Return ONLY one JSON object, no commentary, no code fences: {"head":"headline","body":"paragraph one\\n\\nparagraph two","scene":"..."}.
- The body is 2,000 to 2,080 words (never under 1,930), 18 to 24 paragraphs, no bullet lists, no bold, no section labels.
- Tell the story of the draft in order: how it opened, the early rounds and the first runs on a position, the surprises, the middle rounds, the strange late picks and the kickers and defenses, and how it ended. Give EVERY one of the ten managers real attention, with a letter grade for each manager's draft. Name the best picks and the worst picks of the draft, and the biggest steals and reaches using the data. Say which keepers helped. Recall the pre-draft Draft Order post and say who it got right and wrong, and mention how traded picks changed who picked where.
- Judge picks ONLY from the data given: the round, the overall pick number, the position, the NFL team, whether it was a keeper, and "Sleeper rank" (Sleeper's own player ranking at the time: a pick far later than the rank is a steal, a pick far earlier is a reach). Do NOT claim anything about a player's stats, injuries, age or talent beyond that. Never invent a pick. Double-check every pick number, round and owner.
- Roast fantasy football decisions without mercy but fairly, and never joke about health, money struggles or family. Teasing about fandom, quirks and league history is fine. Never quote lines from books or films. No emoji.
- The private background notes may be used only as light quips, only where it is funny and flows, never listed or repeated word for word.
- "scene" is one or two sentences describing a funny picture of the end of the draft: a grand Middle-earth style hall after a long feast, draft boards and scrolls scattered, ten managers reacting (some celebrating, some in despair). Family friendly, no text or lettering, no exact film characters.`;
const REVIEW_KIND = {
  order: { what: 'the Draft Order post, written right after the lottery and before the draft', fact: 'Make sure traded picks are handled right: a manager does NOT get picks they traded away, and the new owner gets them.', two: 'No real NFL player names and no predictions about which players get drafted: remove them.', len: 'between 1,500 and 1,580 words (never under 1,450)', scene: 'a grand Middle-earth style hall with a giant lottery drum and numbered banners (no people described)' },
  day: { what: 'the Draft Day post, written on the morning of the draft', fact: 'Make sure traded picks and keepers are handled right: a manager does NOT get picks they traded away, and the new owner gets them. Claims about players may rest only on position, NFL team, Sleeper rank and keeper status.', two: 'Every one of the ten managers must be covered. Predictions are fine if they rest on the facts and are clearly predictions.', len: 'between 1,000 and 1,080 words (never under 950)', scene: 'a grand Middle-earth style hall at dawn before the draft, a huge draft board and scrolls ready, ten seats waiting' },
  recap: { what: 'the Draft Recap post, written after the whole draft was finished', fact: 'Judgments about picks must rest only on round, pick number, position, keeper status and Sleeper rank; remove claims about stats, injuries, age or talent.', two: 'Every manager must be covered and get a letter grade.', len: 'between 2,000 and 2,080 words (never under 1,930)', scene: 'a grand Middle-earth style hall after the draft, ten managers reacting, some celebrating and some in despair' },
  projection: { what: 'the Season Projection post, written the day before the NFL season starts', fact: 'Judgments about rosters may rest only on the roster lists, positions, NFL teams, Sleeper ranks, roster strength numbers, last season finishes and Week 1 matchups in the facts; remove claims about stats, injuries, age, schedules or talent that are not there.', two: 'Every one of the ten managers must be covered and appear in the projected order, and the projected order must follow the roster strength order in the facts unless the post gives a reason from the facts.', len: 'between 1,500 and 1,580 words (never under 1,430)', scene: 'a grand Middle-earth style war room on the eve of a great journey, a big map table with ten banners, ten managers studying it' }
};
const draftReviewSystem = kind => { const K = REVIEW_KIND[kind]; return `You are the fact-checking editor for the blog of a fantasy football league called "The Return of the Fellowship" (Lord of the Rings theme). You get the FACTS (the only source of truth) and a draft of ${K.what}. Check it and return the final version.
Check and fix:
1. Every name, slot, round, pick number, owner, trade, roster and history claim must be in the facts and correct. Fix or remove anything wrong or unsupported. Never add a fact that is not in the facts. ${K.fact}
2. ${K.two}
3. No jokes about health, money struggles or family. No quotes from books or films. Private background notes may appear only as light quips, never word for word.
4. It must stay savage and very funny about fantasy football decisions. Tighten flat, repetitive or confusing writing.
5. Length: ${K.len}, plain text, paragraphs separated by a blank line, no bullets, no bold.
6. Rewrite "scene" as one or two sentences describing ONLY the setting of a funny picture that matches the final post: ${K.scene}. Family friendly, no text or lettering, no exact film characters.
Return ONLY one JSON object, no commentary, no code fences: {"head":"headline","body":"paragraphs separated by a blank line","scene":"...","changes":"one sentence on what you fixed, or none"}`; };
async function draftAiPost({ label, system, kind, ask, facts, lo, hi, minParas }) {
  const check = x => {
    if (!x || !x.head || typeof x.body !== 'string') throw new Error('missing head or body');
    const body = x.body.replace(/\*\*/g, '').trim(), w = body.split(/\s+/).length;
    if (w < lo || w > hi) throw new Error(`the post is ${w} words, wanted at least ${lo} and at most ${hi}`);
    if (body.split(/\n\s*\n/).length < minParas) throw new Error('needs more paragraphs, separated by blank lines');
    if (typeof x.scene !== 'string' || x.scene.length < 20) throw new Error('missing scene');
    return { head: String(x.head).trim(), body, scene: x.scene.trim() };
  };
  let draft = null, err = '';
  for (let t = 0; t < 3 && !draft; t++) {
    try { draft = check(jsonObj(await claudeText(system, ask + (err ? `\n\nYour previous answer was rejected: ${err}. Fix that and return the JSON object again.` : '')))); }
    catch (e) { err = e.message; console.warn(`${label} draft attempt ${t + 1} failed:`, err); }
  }
  if (!draft) throw new Error(`no valid ${label} after 3 attempts: ${err}`);
  err = '';
  for (let t = 0; t < 2; t++) {
    try {
      const r = jsonObj(await claudeText(draftReviewSystem(kind), `FACTS:\n${facts}\n\nDRAFT POST (${label}):\nHeadline: ${draft.head}\n\n${draft.body}\n\nCurrent scene idea: ${draft.scene}` + (err ? `\n\nYour previous answer was rejected: ${err}. Fix that and return the JSON object again.` : '')));
      const fin = check(r); console.log(`reviewed ${label}: ${String(r.changes || 'none').slice(0, 200)}`); return fin;
    } catch (e) { err = e.message; console.warn(`${label} review attempt ${t + 1} failed:`, err); }
  }
  console.warn(`the ${label} review failed twice: keeping the first draft`);
  return draft;
}
const MANAGER_NAMES = ['Tadhg', 'Chandler', 'Hailey', 'Bryce', 'David', 'Jason', 'Llorente', 'JP', 'TY', 'Dambro'];
function saveDraftExtra(entries) {
  let a = []; try { a = JSON.parse(fs.readFileSync('draftextra.json', 'utf8')); if (!Array.isArray(a)) a = []; } catch {}
  const keys = new Set(entries.map(x => x.key));
  fs.writeFileSync('draftextra.json', JSON.stringify(entries.concat(a.filter(x => !keys.has(x.key))), null, 1) + '\n');
}
const DAYSYSTEM = `You write ONE blog post for the website of a fantasy football league called "The Return of the Fellowship" (Lord of the Rings theme): the DRAFT DAY post, published on the morning of the league's draft. You are a savage, very funny league columnist.
Rules:
- Return ONLY one JSON object, no commentary, no code fences: {"head":"headline","body":"paragraph one\\n\\nparagraph two","scene":"..."}.
- The body is 1,000 to 1,080 words (never under 950), 10 to 13 paragraphs, no bullet lists, no bold, no section labels.
- Set the scene for tonight: the draft order, who picks where (accounting for every traded pick, so say who really holds the early picks), what the keepers already locked in mean for the board, which managers have the most to prove, and bold predictions for how each manager will approach the draft. Cover all ten managers.
- Use ONLY the facts given. Judge players only by position, NFL team, Sleeper rank and keeper status. Never invent a pick, a trade or a keeper. Predictions are fine if clearly predictions.
- Roast fantasy football decisions without mercy but fairly, and never joke about health, money struggles or family. Teasing about fandom, quirks and league history is fine. Never quote lines from books or films. No emoji.
- The private background notes may be used only as light quips, only where it is funny and flows, never listed or repeated word for word.
- "scene" is one or two sentences describing a funny picture of the morning of the draft: a grand Middle-earth style hall at dawn, a huge draft board, scrolls and ten empty seats waiting. Family friendly, no text or lettering, no exact film characters.`;
const PROJSYSTEM = `You write ONE long blog post for the website of a fantasy football league called "The Return of the Fellowship" (Lord of the Rings theme): the SEASON PROJECTION, published the day before the NFL season starts. You are a savage, very funny league columnist.
Rules:
- Return ONLY one JSON object, no commentary, no code fences: {"head":"headline","body":"paragraph one\\n\\nparagraph two","scene":"..."}.
- The body is 1,500 to 1,580 words (never under 1,430), 13 to 17 paragraphs, no bullet lists, no bold, no section labels.
- Project the whole season. Give a projected finish order for all ten managers, from first to tenth, following the ROSTER STRENGTH ORDER in the facts (you may swap two neighbors only if you give a reason from the facts). Every manager gets real attention: what their roster is built on, where it is thin, and a prediction. Name the projected champion, the runner-up, the manager most likely to take the Toilet Bowl punishment, one surprise team and one disappointment. Mention how each manager did last season where the facts give it. Preview the Week 1 matchups when the facts list them.
- Use ONLY the facts given: rosters, positions, NFL teams, Sleeper ranks, the roster strength numbers, last season's finishes and Week 1 matchups. Do NOT claim anything about a player's stats, injuries, age, schedule or talent beyond that. Never invent a player or a result. Predictions are fine because this is a projection, but say they are predictions.
- Roast fantasy football decisions without mercy but fairly, and never joke about health, money struggles or family. Teasing about fandom, quirks and league history is fine. Never quote lines from books or films. No emoji.
- The private background notes may be used only as light quips, only where it is funny and flows, never listed or repeated word for word.
- "scene" is one or two sentences describing a funny picture on the eve of the season: a grand Middle-earth style war room with a big map table, ten banners and ten managers studying it. Family friendly, no text or lettering, no exact film characters.`;
// the schedule runs every day of the possible draft week; only the real draft day (the Sunday before Labor Day) and the day after do anything
function draftWeekCheck(mode) {
  if (process.env.GITHUB_EVENT_NAME !== 'schedule') return true; // a run started by hand always goes ahead
  const et = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' })), y = et.getFullYear();
  const d = new Date(Date.UTC(y, 8, 1)); while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1); // Labor Day
  const labor = new Date(y, 8, d.getUTCDate()), draft = new Date(y, 8, d.getUTCDate() - 1), today = new Date(y, et.getMonth(), et.getDate());
  const ok = mode === 'preview' ? today.getTime() === draft.getTime() : today.getTime() === labor.getTime();
  if (!ok) console.log(`Today is not ${mode === 'preview' ? 'draft day' : 'the day after the draft'}: nothing to do.`);
  return ok;
}
async function draftDayWrite() { // the Draft Day post: ONE 1,000-word post on the morning of the draft, with one picture
  if (!draftWeekCheck('preview')) return;
  let o; try { o = JSON.parse(fs.readFileSync('draft-order.json', 'utf8')); } catch { throw new Error('draft-order.json is missing'); }
  const info = await withPage(page => page.evaluate(() => ({ lid: LEAGUE_ID, teams: Object.fromEntries(Object.entries(teams).map(([id, t]) => [id, t.name])) })));
  const get = async u => { const r = await fetch('https://api.sleeper.app/v1' + u); if (!r.ok) throw new Error('Sleeper said ' + r.status + ' for ' + u); return r.json(); };
  let keep = '';
  try {
    const d = (await get(`/league/${info.lid}/drafts`)).sort((a, b) => (b.start_time || 0) - (a.start_time || 0))[0];
    if (d) {
      const picks = (await get(`/draft/${d.draft_id}/picks`)).filter(p => p.is_keeper && info.teams[p.roster_id]);
      if (picks.length) { let pdb = {}; try { pdb = await get('/players/nfl'); } catch {} keep = `\n\nKEEPERS ALREADY LOCKED IN ON SLEEPER:\n` + picks.map(p => { const m = p.metadata || {}, r = (pdb[p.player_id] || {}).search_rank; return `${info.teams[p.roster_id]} keeps ${[m.first_name, m.last_name].filter(Boolean).join(' ')} (${m.position || '?'}, ${m.team || '?'}) in round ${p.round}${r && r < 1500 ? `, Sleeper rank ${r}` : ''}`; }).join('\n'); }
    }
  } catch (e) { console.warn('keepers unavailable:', e.message.slice(0, 100)); }
  let brief = await withPage(async page => { await page.evaluate(x => { DRAFT_ORDER = x; }, o); return page.evaluate(() => draftBrief()); });
  if (process.env.MANAGER_NOTES) brief += '\n\n' + process.env.MANAGER_NOTES.trim();
  const facts = `${brief}${keep}`;
  const post = await draftAiPost({ label: 'the Draft Day post', system: DAYSYSTEM, kind: 'day', ask: `Write the Draft Day post covering all ten managers.\n\n${facts}`, facts, lo: 950, hi: 1250, minParas: 9 });
  let file = '';
  if (process.env.OPENAI_API_KEY) {
    try {
      const refs = MANAGER_NAMES.map(n => [n, costumeRef(n)]).filter(x => x[1]);
      const scene = post.scene + (refs.length ? ' The managers shown are ' + refs.map((x, i) => `${x[0]} (the costumed character in attached picture ${i + 1})`).join(', ') + '.' : '');
      const png = await makeImage(scene + ' ' + styleFor(47, 1), refs.map(x => x[1]));
      fs.mkdirSync('posters', { recursive: true }); file = `posters/draft-day-${o.year}.jpg`; toJpg(png, file, 1400); console.log('made', file);
    } catch (e) { console.warn('Draft Day picture skipped:', e.message.slice(0, 150)); }
  }
  saveDraftExtra([{ key: `draftday-${o.year}`, year: String(o.year), kind: 'day', tag: 'Draft Day', pick: 0, managers: [], head: post.head, body: post.body, scene: post.scene, file, date: new Date(Date.now() - 60000).toISOString() }]);
  console.log(`wrote the Draft Day post for ${o.year}: ${post.body.split(/\s+/).length} words`);
}
async function projectionWrite() { // the Season Projection: ONE 1,500-word post the day before the NFL season starts (the Thursday after Labor Day)
  const et = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' })), y = et.getFullYear();
  const lab = new Date(Date.UTC(y, 8, 1)); while (lab.getUTCDay() !== 1) lab.setUTCDate(lab.getUTCDate() + 1);
  const opener = new Date(y, 8, lab.getUTCDate() + 3), today = new Date(y, et.getMonth(), et.getDate());
  if (process.env.GITHUB_EVENT_NAME === 'schedule' && today.getTime() !== opener.getTime() - 864e5) { console.log('Today is not the day before the NFL opener: nothing to do.'); return; }
  const info = await withPage(page => page.evaluate(() => ({ lid: LEAGUE_ID, teams: Object.fromEntries(Object.entries(teams).map(([id, t]) => [id, t.name])) })));
  const get = async u => { const r = await fetch('https://api.sleeper.app/v1' + u); if (!r.ok) throw new Error('Sleeper said ' + r.status + ' for ' + u); return r.json(); };
  const lg = await get(`/league/${info.lid}`), year = String(lg.season || y);
  let ex = []; try { ex = JSON.parse(fs.readFileSync('draftextra.json', 'utf8')); } catch {}
  if (process.env.GITHUB_EVENT_NAME === 'schedule' && ex.some(x => x.key === `seasonproj-${year}`)) { console.log('The Season Projection is already written.'); return; }
  const rosters = await get(`/league/${info.lid}/rosters`), pdb = await get('/players/nfl');
  const rk = p => { const r = (pdb[p] || {}).search_rank; return r && r < 1500 ? r : null; }, val = p => { const r = rk(p); return r ? Math.max(0, 320 - r) : 0; };
  const nameOf = p => { const x = pdb[p] || {}; return x.full_name || [x.first_name, x.last_name].filter(Boolean).join(' ') || 'unknown'; };
  const teams = rosters.filter(r => info.teams[r.roster_id]).map(r => {
    const pl = (r.players || []).filter(p => pdb[p] && ['QB', 'RB', 'WR', 'TE'].includes(pdb[p].position)), by = pos => pl.filter(p => pdb[p].position === pos).sort((a, b) => val(b) - val(a));
    const qb = by('QB').slice(0, 1), rb = by('RB').slice(0, 2), wr = by('WR').slice(0, 3), te = by('TE').slice(0, 1), used = new Set([].concat(qb, rb, wr, te));
    const flex = pl.filter(p => !used.has(p) && ['RB', 'WR', 'TE'].includes(pdb[p].position)).sort((a, b) => val(b) - val(a)).slice(0, 1); flex.forEach(p => used.add(p));
    const starters = [].concat(qb, rb, wr, te, flex), bench = pl.filter(p => !used.has(p)).sort((a, b) => val(b) - val(a)).slice(0, 4);
    const fmt = p => `${nameOf(p)} (${pdb[p].position}, ${pdb[p].team || 'FA'}${rk(p) ? `, rank ${rk(p)}` : ', unranked'})`;
    return { id: r.roster_id, owner: r.owner_id, name: info.teams[r.roster_id], strength: starters.reduce((t, p) => t + val(p), 0), starters: starters.map(fmt), bench: bench.map(fmt), thin: [qb.length ? '' : 'QB', rb.length < 2 ? 'RB' : '', wr.length < 3 ? 'WR' : '', te.length ? '' : 'TE'].filter(Boolean) };
  }).sort((a, b) => b.strength - a.strength);
  if (teams.length < 10) throw new Error('only ' + teams.length + ' teams found');
  let last = '';
  try {
    if (lg.previous_league_id) {
      const pr = (await get(`/league/${lg.previous_league_id}/rosters`)).map(r => ({ owner: r.owner_id, w: r.settings.wins || 0, l: r.settings.losses || 0, pf: (r.settings.fpts || 0) + (r.settings.fpts_decimal || 0) / 100 })).sort((a, b) => b.w - a.w || b.pf - a.pf);
      last = '\n\nLAST SEASON\'S REGULAR-SEASON FINISH:\n' + teams.map(t => { const i = pr.findIndex(x => x.owner === t.owner); return i < 0 ? `${t.name}: no record` : `${t.name}: finished ${i + 1} of ${pr.length} (${pr[i].w}-${pr[i].l}, ${pr[i].pf.toFixed(1)} points)`; }).join('\n');
    }
  } catch (e) { console.warn('last season unavailable:', e.message.slice(0, 100)); }
  let wk1 = '';
  try { const m = await get(`/league/${info.lid}/matchups/1`), g = {}; m.forEach(x => { if (x.matchup_id != null) (g[x.matchup_id] = g[x.matchup_id] || []).push(info.teams[x.roster_id]); }); const L = Object.values(g).filter(a => a.length === 2); if (L.length) wk1 = '\n\nWEEK 1 MATCHUPS:\n' + L.map(a => `${a[0]} vs ${a[1]}`).join('\n'); } catch {}
  const board = 'ROSTER STRENGTH ORDER (strongest first; the number is the sum of 9 starting slots, each worth 320 minus the player\'s Sleeper rank, a rough guide only):\n' + teams.map((t, i) => `${i + 1}. ${t.name}: strength ${t.strength}. Starters: ${t.starters.join('; ')}. Best bench: ${t.bench.join('; ') || 'none'}.${t.thin.length ? ' THIN AT: ' + t.thin.join(', ') + '.' : ''}`).join('\n');
  const notes = process.env.MANAGER_NOTES ? '\n\n' + process.env.MANAGER_NOTES.trim() : '';
  const facts = `THE ${year} SEASON STARTS TOMORROW. The league is a 1 QB, 2 RB, 3 WR, 1 TE, 1 FLEX keeper league with 10 teams; the top 6 make the playoffs (top 2 get byes) and the Toilet Bowl punishment is 18 holes caddying for the champion.\n\n${board}${last}${wk1}${notes}`;
  const post = await draftAiPost({ label: 'the Season Projection', system: PROJSYSTEM, kind: 'projection', ask: `Write the Season Projection covering all ten managers.\n\n${facts}`, facts, lo: 1430, hi: 1800, minParas: 12 });
  let file = '';
  if (process.env.OPENAI_API_KEY) {
    try {
      const refs = MANAGER_NAMES.map(n => [n, costumeRef(n)]).filter(x => x[1]);
      const scene = post.scene + (refs.length ? ' The managers shown are ' + refs.map((x, i) => `${x[0]} (the costumed character in attached picture ${i + 1})`).join(', ') + '.' : '');
      const png = await makeImage(scene + ' ' + styleFor(53, 2), refs.map(x => x[1]));
      fs.mkdirSync('posters', { recursive: true }); file = `posters/season-projection-${year}.jpg`; toJpg(png, file, 1400); console.log('made', file);
    } catch (e) { console.warn('Season Projection picture skipped:', e.message.slice(0, 150)); }
  }
  saveDraftExtra([{ key: `seasonproj-${year}`, year, kind: 'projection', tag: 'Season Projection', pick: 0, managers: [], head: post.head, body: post.body, scene: post.scene, file, date: new Date(Date.now() - 60000).toISOString() }]);
  console.log(`wrote the Season Projection for ${year}: ${post.body.split(/\s+/).length} words`);
}
async function draftReviewWrite() { // the Draft Recap: ONE 2,000-word post on the finished draft, with one picture (written the day after the draft)
  if (!draftWeekCheck('review')) return;
  let o; try { o = JSON.parse(fs.readFileSync('draft-order.json', 'utf8')); } catch { throw new Error('draft-order.json is missing'); }
  const info = await withPage(page => page.evaluate(() => ({ lid: LEAGUE_ID, teams: Object.fromEntries(Object.entries(teams).map(([id, t]) => [id, t.name])) })));
  const get = async u => { const r = await fetch('https://api.sleeper.app/v1' + u); if (!r.ok) throw new Error('Sleeper said ' + r.status + ' for ' + u); return r.json(); };
  const drafts = (await get(`/league/${info.lid}/drafts`)).sort((a, b) => (b.start_time || 0) - (a.start_time || 0));
  const d = drafts[0]; if (!d) throw new Error('Sleeper shows no draft for this league (is the league ID the new season?)');
  if (d.status !== 'complete') { console.log(`The Sleeper draft is "${d.status}", not complete yet: no recap written. Run draft = review by hand once it is done.`); return; }
  const picks = (await get(`/draft/${d.draft_id}/picks`)).filter(p => info.teams[p.roster_id]);
  if (picks.length < 50) throw new Error('only ' + picks.length + ' picks found');
  let pdb = {}; try { pdb = await get('/players/nfl'); } catch (e) { console.warn('Sleeper player ranks unavailable:', e.message.slice(0, 100)); }
  const rank = p => { const r = (pdb[p.player_id] || {}).search_rank; return r && r < 1500 ? r : null; };
  const nm = p => info.teams[p.roster_id], pl = p => { const m = p.metadata || {}; return `${[m.first_name, m.last_name].filter(Boolean).join(' ') || 'unknown player'} (${m.position || '?'}, ${m.team || '?'})`; };
  const line = p => `R${p.round} #${p.pick_no}: ${pl(p)}${p.is_keeper ? ' [keeper]' : ''}${rank(p) ? `, Sleeper rank ${rank(p)}` : ''}`;
  const sorted = picks.slice().sort((a, b) => a.pick_no - b.pick_no);
  const board = 'THE WHOLE DRAFT, pick by pick (round, overall pick, player, position, NFL team, Sleeper rank when it has one, and who took him):\n' + sorted.map(p => `${line(p)} - ${nm(p)}`).join('\n');
  const val = sorted.filter(p => rank(p) && rank(p) <= 250 && !p.is_keeper && !['K', 'DEF'].includes((p.metadata || {}).position)).map(p => ({ p, v: p.pick_no - rank(p) }));
  const steals = val.slice().sort((a, b) => b.v - a.v).slice(0, 8), reaches = val.slice().sort((a, b) => a.v - b.v).slice(0, 8);
  const extra = `\n\nBIGGEST STEALS (picked later than Sleeper's rank):\n${steals.map(x => `${line(x.p)} - ${nm(x.p)} (${x.v} picks later than his rank)`).join('\n')}\n\nBIGGEST REACHES (picked earlier than Sleeper's rank):\n${reaches.map(x => `${line(x.p)} - ${nm(x.p)} (${-x.v} picks earlier than his rank)`).join('\n')}\n\nPICKS PER MANAGER:\n${Array.from(new Set(sorted.map(nm))).map(n => `${n}: ` + sorted.filter(p => nm(p) === n).map(p => `R${p.round} #${p.pick_no} ${pl(p)}${p.is_keeper ? ' [keeper]' : ''}`).join('; ')).join('\n')}`;
  let brief = await withPage(async page => { await page.evaluate(x => { DRAFT_ORDER = x; }, o); return page.evaluate(() => draftBrief()); });
  if (process.env.MANAGER_NOTES) brief += '\n\n' + process.env.MANAGER_NOTES.trim();
  let pre = ''; try { const a = JSON.parse(fs.readFileSync('draftposts.json', 'utf8')); const p = a.find(x => String(x.year) === String(o.year)); if (p) pre = `\n\nTHE DRAFT ORDER POST the league site published after the lottery (recall it, and say who it got right and wrong):\n${p.body}`; } catch {}
  const facts = `${brief}${pre}\n\n${board}${extra}`;
  const post = await draftAiPost({ label: 'the Draft Recap', system: RECAPSYSTEM, kind: 'recap', ask: `Write the Draft Recap covering all ten managers.\n\n${facts}`, facts, lo: 1930, hi: 2400, minParas: 16 });
  let file = '';
  if (process.env.OPENAI_API_KEY) {
    try {
      const refs = MANAGER_NAMES.map(n => [n, costumeRef(n)]).filter(x => x[1]);
      const scene = post.scene + (refs.length ? ' The managers shown are ' + refs.map((x, i) => `${x[0]} (the costumed character in attached picture ${i + 1})`).join(', ') + '.' : '');
      const png = await makeImage(scene + ' ' + styleFor(43, 3), refs.map(x => x[1]));
      fs.mkdirSync('posters', { recursive: true }); file = `posters/draft-recap-${o.year}.jpg`; toJpg(png, file, 1400); console.log('made', file);
    } catch (e) { console.warn('Draft Recap picture skipped:', e.message.slice(0, 150)); }
  }
  saveDraftExtra([{ key: `draftrecap-${o.year}`, year: String(o.year), kind: 'recap', tag: 'Draft Recap', pick: 0, managers: [], head: post.head, body: post.body, scene: post.scene, file, date: new Date(Date.now() - 60000).toISOString() }]);
  console.log(`wrote the Draft Recap for ${o.year}: ${post.body.split(/\s+/).length} words`);
}
// ---- Matchup preview pictures: the two costumed managers face to face, in a scene that fits the kind of game ----
const PREVIEW_SCENES = {
  'playoffs': 'two costumed heroes facing each other across a stone bridge at dawn before a great battle, banners snapping in the wind, a golden light behind them, tense and epic, both looking determined',
  'toilet bowl': 'two costumed characters facing each other on a muddy crossroads in a misty swamp, a lone lantern between them and a comically large golf caddie bag waiting at the end of the road, both looking nervous and determined to escape it',
  'rivalry week': 'two costumed rivals squaring up in a torch-lit arena, rival banners behind each of them, sparks flying between them, a playful and fierce stare-down'
};
async function previewPictures(stories, week, season) {
  if (!process.env.OPENAI_API_KEY) { console.log('OPENAI_API_KEY not set: the matchup previews get no pictures'); return; }
  let n = 0;
  for (const st of stories) {
    const tag = String(st.tag || '').toLowerCase(); if (!PREVIEW_SCENES[tag]) continue;
    const names = (st.managers || []).slice(0, 2), refs = names.map(x => [x, costumeRef(x)]).filter(x => x[1]);
    const slug = String(st.key || n).replace(/[^a-z0-9-]/gi, '-').toLowerCase().slice(0, 40), file = `posters/preview-s${season}-wk${week}-${slug}.jpg`;
    try {
      if (fs.existsSync(file)) { st.file = file; continue; }
      const who = refs.length === 2 ? ` Attached picture 1 is ${refs[0][0]} and attached picture 2 is ${refs[1][0]}: draw exactly those two costumed characters, ${refs[0][0]} on the left and ${refs[1][0]} on the right, each keeping his or her own costume and face. Neither holds a trophy.` : refs.length === 1 ? ` The costumed character in the attached picture is ${refs[0][0]}, drawn facing an unseen rival.` : '';
      const png = await makeImage((PREVIEW_SCENES[tag] + '.' + who).trim() + ' ' + styleFor(Number(week) * 7 + n * 3, n % 3), refs.map(x => x[1]));
      fs.mkdirSync('posters', { recursive: true }); toJpg(png, file, 1400); st.file = file; console.log('made', file);
    } catch (e) { console.warn('preview picture skipped for', st.head, e.message.slice(0, 140)); }
    n++;
  }
}

// ---- The daily 6:15 am run: Winners and Losers after a primetime game, then whichever weekly post is due today ----
const etYmd = d => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
async function espnWeek() { // the NFL games ESPN lists for the current week
  try {
    const r = await fetch('https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard', { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; fellowship-site)', Accept: 'application/json' } });
    if (!r.ok) { console.warn('ESPN answered', r.status); return []; }
    return ((await r.json()).events || []).map(e => ({ id: e.id, t: Date.parse(e.date), state: (((e.status || {}).type) || {}).state }));
  } catch (e) { console.warn('ESPN problem:', e.message.slice(0, 100)); return []; }
}
async function dailyStep(when = 'morning') {
  let old = []; try { old = JSON.parse(fs.readFileSync('stories.json', 'utf8')); if (!Array.isArray(old)) old = old.stories || []; } catch {}
  const recent = (re, days = 5) => old.some(s => re.test(s.tag || '') && !s.retired && Date.now() - Date.parse(s.date) < days * 864e5);
  const dow = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short' }).format(new Date()), today = etYmd(Date.now());
  if (when === 'noon') { // backup for Wednesday noon (Thursday or Friday): Gandalf's Pick, only if the morning run did not write it (no matchup previews any more)
    const kinds = [];
    if (['Wed', 'Thu', 'Fri'].includes(dow) && !recent(/^gandalf/i, 3)) kinds.push('pick');
    if (dow === 'Wed') kinds.push('recap'); // backup: written only if the morning run found Sleeper still on the old week (weeklyRun drops it when that week already has its recap)
    console.log(`Noon check: ${dow} ${today}; writing: ${kinds.join(', ') || 'nothing'}.`);
    if (kinds.length) { KIND = new Set(kinds); await weeklyRun(); }
    return;
  }
  if (dow === 'Tue' && process.env.GITHUB_EVENT_NAME === 'schedule') { console.log('Tuesday: no posts, because Sleeper does not finalize the week until Wednesday morning.'); return; }
  try { await primetimeStep(); } catch (e) { console.warn('winners and losers step failed:', e.message); }
  if (dow === 'Mon') { try { await mondayStep(); } catch (e) { console.warn('Monday Outlook step failed:', e.message); } }
  const ev = await espnWeek(), first = ev.length ? Math.min(...ev.map(x => x.t).filter(Boolean)) : 0, kinds = [];
  // Wednesday morning (or Thursday or Friday, if Wednesday's run was missed): Sleeper has finalized the week, so the Weekly Recap (the previews follow about 12 hours later)
  if (['Wed', 'Thu', 'Fri'].includes(dow)) kinds.push('recap'); // weeklyRun skips it when that week already has a recap, so a wrongly numbered earlier post can no longer block the real one
  // Gandalf's Pick goes up with the recap on Wednesday morning (decided Dec 23, 2026); Thursday or Friday only if Wednesday's run was missed
  if (['Wed', 'Thu', 'Fri'].includes(dow) && !recent(/^gandalf/i, 3)) kinds.push('pick');
  // the morning of the week's first game: Gandalf's Pick
  if (first && etYmd(first) === today && !recent(/^gandalf/i, 3)) kinds.push('pick'); // normally written Wednesday morning with the recap; this is the backup
  console.log(`Daily check: ${dow} ${today}; ESPN games ${ev.length}; first game ${first ? new Date(first).toISOString() : 'unknown'}; writing: ${kinds.join(', ') || 'nothing from the weekly set'}.`);
  KIND = new Set(kinds);
  await weeklyRun(); // with nothing to write it still checks whether the champion is decided (then the Champion post, and the Season Recap a day later)
}
async function main() {
  if (process.env.DRAFT_MODE === 'portraits') return portraitsStep();
  if (process.env.DRAFT_MODE === 'standees') return standeesStep();
  if (process.env.DRAFT_MODE === 'art') return artStep();
  if (process.env.DRAFT_MODE === 'holidays') return holidaysStep();
  if (process.env.DRAFT_MODE === 'themes') return themesStep();
  if (process.env.DRAFT_MODE === 'winners') return primetimeStep();
  if (process.env.DRAFT_MODE === 'daily') return dailyStep('morning');
  if (process.env.DRAFT_MODE === 'noon' || process.env.DRAFT_MODE === 'evening') return dailyStep('noon');
  if (process.env.DRAFT_MODE === 'monday') return mondayStep();
  if (process.env.DRAFT_MODE === 'bigcards') return bigcardsStep();
  if (process.env.DRAFT_MODE === 'sharepages') return;
  if (process.env.DRAFT_MODE === 'chars') return charsStep();
  if (process.env.DRAFT_MODE === 'draw') return draftDraw();
  if (process.env.DRAFT_MODE === 'posts') return draftWrite();
  if (process.env.DRAFT_MODE === 'preview' || process.env.DRAFT_MODE === 'day') return draftDayWrite();
  if (process.env.DRAFT_MODE === 'projection') return projectionWrite();
  if (process.env.DRAFT_MODE === 'review') return draftReviewWrite();
  return weeklyRun();
}
async function weeklyRun() {
  if (!process.env.ANTHROPIC_API_KEY && !process.env.API_URL) throw new Error('ANTHROPIC_API_KEY is not set');
  let brief = await getBrief();
  // the champion is decided: start the off-season clock (runs stop 7 days later and come back on the next September 6)
  try {
    let fz = {}; try { fz = JSON.parse(fs.readFileSync('freeze.json', 'utf8')); } catch {}
    if (OVER && !fz.since) {
      const n = new Date(), y = n.getUTCMonth() >= 8 ? n.getUTCFullYear() + 1 : n.getUTCFullYear();
      fs.writeFileSync('freeze.json', JSON.stringify({ since: n.toISOString(), resume: `${y}-09-06T04:00:00Z` }, null, 1) + '\n');
      console.log(`Champion decided. Weekly runs stop after 7 days and resume ${y}-09-06.`);
    }
  } catch (e) { console.warn('freeze note skipped', e.message); }
  // keep a history of Toilet Bowl odds for the Live tab's "change" arrows (always write the file so the workflow can add it)
  try {
    let sn = []; try { sn = JSON.parse(fs.readFileSync('snapshots.json', 'utf8')); if (!Array.isArray(sn)) sn = []; } catch {}
    if (SNAP && (!sn.length || SNAP.ts - sn[sn.length - 1].ts > 6 * 36e5)) sn.push(SNAP);
    fs.writeFileSync('snapshots.json', JSON.stringify(sn.slice(-400), null, 1));
  } catch (e) { console.warn('snapshot skipped', e.message); }
  // pre-game win chances: keep only the first saved set for each game, so later runs never overwrite what the site said before kickoff
  try {
    let pr = []; try { pr = JSON.parse(fs.readFileSync('predictions.json', 'utf8')); if (!Array.isArray(pr)) pr = []; } catch {}
    if (PRED && PRED.games) { const have = new Set(pr.map(x => `${x.season}-${x.week}-${x.a}-${x.b}`)); PRED.games.forEach(x => { const k = `${PRED.season}-${PRED.week}-${x.a}-${x.b}`; if (!have.has(k)) pr.push({ season: PRED.season, week: PRED.week, ts: PRED.ts, a: x.a, b: x.b, pa: x.pa, ta: x.ta, tb: x.tb, br: x.br }); }); }
    fs.writeFileSync('predictions.json', JSON.stringify(pr, null, 1) + '\n');
  } catch (e) { console.warn('predictions skipped', e.message); }
  // injury reports: one saved on the Wednesday morning run and one on the Sunday noon run, each kept exactly as it was when posted (the page shows Wednesday's until Friday 6 am and Sunday's until 2 pm Eastern)
  try {
    let ij = []; try { ij = JSON.parse(fs.readFileSync('injuries.json', 'utf8')); if (!Array.isArray(ij)) ij = []; } catch {}
    const dow = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short' }).format(new Date()), slot = dow === 'Wed' ? 'wed' : dow === 'Sun' ? 'sun' : null;
    if (INJ && INJ.list && INJ.list.length && slot && !ij.some(x => String(x.season) === String(INJ.season) && x.week === INJ.week && x.slot === slot)) { ij.push({ season: INJ.season, week: INJ.week, slot, ts: INJ.ts, list: INJ.list }); console.log(`Saved the ${slot} injury report: ${INJ.list.length} starters.`); }
    else console.log('Injury report: nothing new to save (' + (slot ? slot : 'not a Wednesday or Sunday') + (INJ && INJ.list ? ', ' + INJ.list.length + ' on the list' : ', no player data') + ').');
    fs.writeFileSync('injuries.json', JSON.stringify(ij.slice(-30), null, 1) + '\n');
  } catch (e) { console.warn('injuries skipped', e.message); }
  if (process.env.MANAGER_NOTES) brief += '\n\n' + process.env.MANAGER_NOTES.trim();
  const names = [...brief.matchAll(/^\d+\. (\w+),/gm)].map(x => x[1]);
  const week = (brief.match(/Current week: (\d+)/) || [])[1] || '0', season = (brief.match(/Season: (\d{4})/) || [])[1] || '';
  if (names.length < 4) throw new Error('could not read standings from the brief');
  if (OVER) { await finalStep(brief, season, week); return; }
  { // never write a second Weekly Recap for a week that already has one (Sleeper may not have moved to the new week yet): wait for the next run instead
    const lcw = (brief.match(/LAST COMPLETED WEEK (\d+)/) || [])[1];
    { // Sleeper may still be on the old week: never write a second pick or second set of previews for a week that already has them
      let st1 = []; try { st1 = JSON.parse(fs.readFileSync('stories.json', 'utf8')); if (!Array.isArray(st1)) st1 = st1.stories || []; } catch {}
      const mine = x => !x.retired && new RegExp(`^(s${season}-)?wk${week}-`).test(x.key || '') && Date.now() - Date.parse(x.date) < 40 * 864e5;
      if (KIND.has('pick') && st1.some(x => /^gandalf/i.test(x.tag || '') && mine(x))) { KIND.delete('pick'); console.log(`Gandalf's Pick for week ${week} already exists, so none is written now (Sleeper has not moved to the new week yet).`); }
      if (KIND.has('previews') && st1.some(x => /^(playoffs|toilet bowl|rivalry week)$/i.test(x.tag || '') && mine(x))) { KIND.delete('previews'); console.log(`Matchup previews for week ${week} already exist, so none are written now (Sleeper has not moved to the new week yet).`); }
    }
    if (KIND.has('recap') && lcw) {
      let st0 = []; try { st0 = JSON.parse(fs.readFileSync('stories.json', 'utf8')); if (!Array.isArray(st0)) st0 = st0.stories || []; } catch {}
      if (st0.some(x => /^weekly recap$/i.test(x.tag || '') && !x.retired && new RegExp(`Week ${lcw}\\b`).test(x.head || '') && Date.now() - Date.parse(x.date) < 40 * 864e5)) { KIND.delete('recap'); console.log(`A Weekly Recap for week ${lcw} already exists, so none is written now. The next run will write the new week's recap once Sleeper has moved on.`); }
    }
  }
  if (!KIND.size) { console.log('No weekly post is due today.'); return; } // after the championship: only the Champion post and the Season Recap (no weekly recap, pick, Comic Desk, matchup or stat posts)
  let stories, err = '';
  for (let t = 0; t < 3 && !stories; t++) {
    try { stories = parseStories(await ask(brief, err ? `\nYour previous answer was rejected: ${err}. Fix that and return the JSON array again.` : ''), names); }
    catch (e) { err = e.message; console.warn('attempt', t + 1, 'failed:', err); }
  }
  if (!stories) throw new Error('no valid stories after 3 attempts: ' + err);
  stories = stories.filter(x => /^(gandalf|weekly recap|rivalry recap|playoffs|toilet bowl|rivalry week|season recap)/i.test(x.tag || '')); // the stat posts and ordinary matchup stories are gone
  if (!KIND.has('recap')) stories = stories.filter(x => !/^(weekly recap|rivalry recap)$/i.test(x.tag || ''));
  if (!KIND.has('previews')) stories = stories.filter(x => !/^(playoffs|toilet bowl|rivalry week)$/i.test(x.tag || ''));
  if (!KIND.has('pick')) stories = stories.filter(x => !/^gandalf/i.test(x.tag || ''));
  await previewPictures(stories, week, season);
  { // Gandalf's Pick: fixed title, dated 10:00 am Eastern like the recap
    const gi = stories.findIndex(x => /^gandalf/i.test(x.tag || ''));
    if (gi >= 0) {
      const g = stories.splice(gi, 1)[0], names = (PICK && PICK.names) || g.managers || []; g.tag = "Gandalf's Pick"; g.head = `Gandalf's Pick of the Week: ${names.join(' vs ')}`;
      const n = Date.now(), et = new Date(new Date(n).toLocaleString('en-US', { timeZone: 'America/New_York' })), off = et.getTime() - new Date(n).getTime();
      const ten = new Date(et.getFullYear(), et.getMonth(), et.getDate(), 9, 30, 0).getTime() - off;
      g._date = (n > ten - 3 * 36e5 && n < ten + 6 * 36e5) ? new Date(ten - 60000).toISOString() : new Date(n - 120000).toISOString();
      stories.unshift(g);
    }
  }
  { // Weekly Recap: fixed title with the week number, listed first, dated 10:00 am Eastern on the day it is published
    const rw = (brief.match(/LAST COMPLETED WEEK (\d+)/) || [])[1], ri = stories.findIndex(x => /^weekly recap$/i.test(x.tag || ''));
    if (ri >= 0) {
      const r = stories.splice(ri, 1)[0]; if (rw) r.head = `Weekly Recap: Week ${rw}`; r.tag = 'Weekly Recap';
      const n = Date.now(), et = new Date(new Date(n).toLocaleString('en-US', { timeZone: 'America/New_York' })), off = et.getTime() - new Date(n).getTime();
      const ten = new Date(et.getFullYear(), et.getMonth(), et.getDate(), 9, 30, 0).getTime() - off;
      r._date = (n > ten - 3 * 36e5 && n < ten + 6 * 36e5) ? new Date(ten).toISOString() : new Date(n - 60000).toISOString();
      stories.unshift(r); RECAP_STORY = r;
    }
  }
  let old = []; try { old = JSON.parse(fs.readFileSync('stories.json', 'utf8')); if (!Array.isArray(old)) old = old.stories || []; } catch {}
  fs.writeFileSync('stories.json', JSON.stringify(merge(old, stories, week, Date.now(), season).map(x => (process.env.RECAP === 'no' && /^weekly recap$/i.test(x.tag || '') && !x.retired) ? { ...x, retired: true } : x), null, 1));
  console.log(`wrote ${stories.length} stories for week ${week}`);
  const has = re => stories.some(x => re.test(x.tag || ''));
  try { if (has(/^weekly recap$/i)) await recapStep(RECAPPIC); } catch (e) { console.warn('recap picture skipped:', e.message); }
  try { if (has(/^weekly recap$/i)) await discordStep(RECAP_STORY); } catch (e) { console.warn('Discord post skipped:', e.message); }
  try { if (has(/^gandalf/i)) await pickStep(PICK); } catch (e) { console.warn('pick picture skipped:', e.message); }
  try { if (stories.some(x => /season recap/i.test(x.tag || ''))) await seasonStep(brief, season); } catch (e) { console.warn('season picture skipped:', e.message); }
}
// ---- Instagram captions: a short teaser written by Claude for the Weekly Recap, Champion and Draft Order posts. The page shows it when someone taps Share to Instagram. ----
const IGSYSTEM = `You write the Instagram caption for a post on a fantasy football league website ("The Return of the Fellowship", Lord of the Rings theme). The request gives the full post. Write a punchy teaser that makes people want to read it, in the voice of a funny league columnist.
Rules:
- Return ONLY the caption text, no quotes, no commentary.
- 70 to 120 words, under 800 characters. Start with a hooky first line. Then 2 to 4 short lines teasing the best storylines, names and numbers from the post (use only what is in the post). Do not give away the final result or the punchline of the biggest story: leave them wanting more.
- Put each idea on its own short line with a blank line between lines. Do not copy sentences from the post: write new ones.
- Fantasy football roasting is fine, but never joke about health, money struggles or family. Never quote books or films. At most two emoji.
- Finish with a line "Full story: link in bio" and then one line with 3 or 4 hashtags, including #FantasyFootball and #TheReturnOfTheFellowship.`;
async function igCaptions() {
  if (!process.env.ANTHROPIC_API_KEY && !process.env.API_URL) return;
  if (['portraits', 'standees', 'art', 'chars', 'draw', 'holidays', 'themes', 'winners'].includes(process.env.DRAFT_MODE || '')) return;
  const want = (/^(weekly recap|champion|draft order)$/i);
  const one = async e => { try { const c = String(await claudeText(IGSYSTEM, `POST TITLE: ${e.head}\n\n${e.body}`)).trim().replace(/^["']|["']$/g, ''); if (c.length >= 120 && c.length <= 1500 && /link in bio/i.test(c)) { e.ig = c; return true; } console.warn('caption rejected for', e.key); } catch (err) { console.warn('caption skipped for', e.key, err.message.slice(0, 120)); } return false; };
  for (const [file, list] of [['stories.json', null], ['draftposts.json', null]]) {
    try {
      let a = JSON.parse(fs.readFileSync(file, 'utf8')); const arr = Array.isArray(a) ? a : (a.stories || []); let n = 0, changed = false;
      for (const e of arr) { if (n >= 12) break; if (!e || e.ig || !e.body || !want.test(e.tag || '')) continue; if (file === 'stories.json' && n >= 4) break; n++; if (await one(e)) changed = true; }
      if (changed) { fs.writeFileSync(file, JSON.stringify(Array.isArray(a) ? arr : { ...a, stories: arr }, null, file === 'stories.json' ? 1 : 1) + '\n'); console.log('wrote Instagram captions into', file); }
    } catch (e) { if (e.code !== 'ENOENT') console.warn('Instagram captions skipped for', file, e.message.slice(0, 120)); }
  }
}
// ---- Teasers: two sentences under each post on the Live tab, written by Claude to make people want to read the whole post. ----
const TSYSTEM = `You write the short teaser shown under a post's headline on a fantasy football league website ("The Return of the Fellowship", Lord of the Rings theme). The request gives the full post. Write EXACTLY two sentences, 30 to 50 words in all, that make a reader want to click and read the rest.
Rules:
- Return ONLY the two sentences, no quotes, no label.
- Tease the most intriguing storyline or a question the post answers, using only facts in the post. Do NOT give away the result, the punchline or the winner. Do not copy sentences from the post.
- Funny and inviting, in the voice of the post. Never joke about health, money struggles or family. No emoji.`;
async function teasers() {
  if (!process.env.ANTHROPIC_API_KEY && !process.env.API_URL) return;
  if (['portraits', 'standees', 'art', 'chars', 'draw', 'holidays', 'themes', 'winners'].includes(process.env.DRAFT_MODE || '')) return;
  const one = async e => { try { const c = String(await claudeText(TSYSTEM, `POST TITLE: ${e.head}\n\n${e.body}`)).trim().replace(/^["']|["']$/g, '').replace(/\s+/g, ' '); const n = (c.match(/[.!?](\s|$)/g) || []).length, w = c.split(/\s+/).length; if (n >= 2 && n <= 3 && w >= 20 && w <= 70) { e.teaser = c; return true; } console.warn('teaser rejected for', e.key); } catch (err) { console.warn('teaser skipped for', e.key, err.message.slice(0, 120)); } return false; };
  for (const file of ['stories.json', 'draftposts.json', 'draftextra.json']) {
    try {
      const a = JSON.parse(fs.readFileSync(file, 'utf8')), arr = Array.isArray(a) ? a : (a.stories || []); let n = 0, changed = false;
      for (const e of arr) { if (n >= 16) break; if (!e || e.teaser || !e.body || String(e.body).split(/\s+/).length < 150) continue; n++; if (await one(e)) changed = true; }
      if (changed) { fs.writeFileSync(file, JSON.stringify(Array.isArray(a) ? arr : { ...a, stories: arr }, null, 1) + '\n'); console.log('wrote teasers into', file); }
    } catch (e) { if (e.code !== 'ENOENT') console.warn('teasers skipped for', file, e.message.slice(0, 120)); }
  }
}
// ---- Matchup history notes: about 100 words per matchup, written by Claude from the real series record. The page shows them in the matchup pop-up. ----
const MSYSTEM = `You write the "matchup history" note shown in the detail view of one fantasy football matchup, for a league website called "The Return of the Fellowship" (Lord of the Rings theme). The request gives the FACTS about the two managers: this season's records and scoring, and the history of the series between them.
Rules:
- Return ONLY the note: one paragraph of 90 to 110 words, plain text, no title, no quotes.
- Tell it as a story, like a funny columnist introducing the fight: the rivalry, the grudge, who has had the upper hand, a memorable game, what each manager is bringing into this one. Do NOT just list statistics: use at most four numbers.
- Use ONLY the facts given. Never invent games, scores or events. If they have never met, say so and build the note around how each manager's season has gone.
- Do NOT predict the winner. Roast fantasy football performance lightly, but never joke about health, money struggles or family. Never quote books or films. No emoji.`;
async function matchupNotes() {
  if (!process.env.ANTHROPIC_API_KEY && !process.env.API_URL) return;
  if (['portraits', 'standees', 'art', 'chars', 'draw', 'holidays', 'themes', 'winners', 'posts', 'preview', 'review'].includes(process.env.DRAFT_MODE || '')) return;
  try {
    const games = await withPage(page => page.evaluate(() => {
      const wk = weeks[liveWeek] || [], by = {}; wk.forEach(m => { if (m.matchup_id != null) (by[m.matchup_id] = by[m.matchup_id] || []).push(m.roster_id); });
      return Object.values(by).filter(p => p.length === 2).map(p => ({ key: mnKey(p[0], p[1]), a: teams[p[0]].name, b: teams[p[1]].name, week: liveWeek, season: SEASON, facts: matchupSynopsis(p[0], p[1], true), po: liveWeek > regEnd }));
    }));
    if (!games.length) { console.log('No matchups this week: no matchup notes written.'); return; }
    let old = {}; try { old = JSON.parse(fs.readFileSync('matchup-notes.json', 'utf8')); if (!old || Array.isArray(old)) old = {}; } catch {}
    let n = 0;
    for (const g of games) {
      if (old[g.key] && old[g.key].text) continue;
      let err = '', done = false;
      for (let tr = 0; tr < 3 && !done; tr++) {
        try {
          const txt = String(await claudeText(MSYSTEM, `MATCHUP: ${g.a} vs ${g.b}, Week ${g.week} of ${g.season}${g.po ? ' (playoffs, a Toilet Bowl or championship-bracket game)' : ''}.\n\nFACTS:\n${g.facts}` + (err ? `\n\nYour previous answer was rejected: ${err}. Fix that and return only the paragraph.` : ''))).trim().replace(/^["']|["']$/g, '').replace(/\s*\n+\s*/g, ' ');
          const w = txt.split(/\s+/).length; if (w < 80 || w > 130) throw new Error(`it is ${w} words, wanted 90 to 110`);
          old[g.key] = { text: txt, date: new Date().toISOString() }; done = true; n++;
        } catch (e) { err = e.message; console.warn('matchup note attempt', tr + 1, 'for', g.key, 'failed:', err.slice(0, 120)); }
      }
    }
    if (n) { fs.writeFileSync('matchup-notes.json', JSON.stringify(old, null, 1) + '\n'); console.log('wrote', n, 'matchup notes'); }
  } catch (e) { console.warn('matchup notes skipped:', e.message.slice(0, 160)); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) main().then(() => igCaptions()).then(() => teasers()).then(() => matchupNotes()).then(() => sharePages()).catch(e => { console.error(e); process.exit(1); });
