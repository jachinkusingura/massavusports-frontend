#!/usr/bin/env node
/**
 * MassavuSports automatic content generator.
 * Pulls live verified fixtures/results & recap editorial notes from Supabase
 * (with fallback to admin-editor.html) and writes:
 *   - index.html            (updates static KPIs, fallback fixtures, and editorial summary)
 *   - clubs.html            (directory + distinct profiles for all clubs)
 *   - recaps.html           (index of weekly recaps + live Supabase auto-updater)
 *   - recaps/<monday>.html  (one verified weekly recap per week with FT results)
 *   - sitemap.xml           (all public pages with current lastmod)
 *
 * Run: node tools/generate-content.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SITE = 'https://www.massavusports.com';
const SUPA_URL = 'https://enjwjpjuyeedqfintqzt.supabase.co';
const SUPA_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVuandqcGp1eWVlZHFmaW50cXp0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzc2NTU0OTQsImV4cCI6MjA5MzIzMTQ5NH0.AY7tdZar9qmA0Cyd5FLQgn12nTBROKTGGtlkNv9szio';

const notesPath = path.join(__dirname, 'club-notes.json');
const NOTES = fs.existsSync(notesPath) ? JSON.parse(fs.readFileSync(notesPath, 'utf8')) : {};

const UPL = 'Uganda Premier League';
const BIG = 'FUFA Big League';
const LOGOS = {
  'Entebbe UPPC': 'assets/images/entebbe_uppc_logo.png',
  'Lugazi FC': 'assets/images/lugazi_logo.png',
  'Onduparaka': 'assets/images/onduparaka_logo.png'
};

// ---------- helpers ----------
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
const DAY = 86400000;
const toD = s => new Date(s + 'T00:00:00Z');
const fmtShort = d => toD(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const iso = d => d.toISOString().slice(0, 10);
const mondayOf = s => { const d = toD(s); const dow = (d.getUTCDay() + 6) % 7; return new Date(d.getTime() - dow * DAY); };
const ord = n => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : (/(ch|s)$/.test(w) ? 'es' : 's'));

async function loadFromSupabase() {
  try {
    const headers = { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}` };
    const [mRes, rRes] = await Promise.all([
      fetch(`${SUPA_URL}/rest/v1/massavu_matches?select=id,competition,kickoffutc,home,away,scoreh,scorea,status&limit=2000`, { headers }),
      fetch(`${SUPA_URL}/rest/v1/massavu_lineups?match_id=like.recap_*&select=*`, { headers })
    ]);
    if (!mRes.ok) throw new Error('Supabase matches HTTP ' + mRes.status);
    const rows = await mRes.json();
    const matches = (Array.isArray(rows) ? rows : []).map(r => {
      const k = String(r.kickoffutc || '');
      return {
        id: Number(r.id) || 0,
        comp: r.competition,
        date: k ? k.slice(0, 10) : '',
        kickoffutc: k,
        home: r.home,
        away: r.away,
        sh: Number(r.scoreh || 0),
        sa: Number(r.scorea || 0),
        status: r.status || 'Scheduled'
      };
    }).filter(x => x.comp && x.home && x.away);

    const recapNotes = {};
    if (rRes.ok) {
      const rRows = await rRes.json();
      if (Array.isArray(rRows)) {
        rRows.forEach(r => {
          if (r && r.lineup && typeof r.lineup === 'object') {
            const wk = r.lineup.weekMonday || String(r.match_id || '').replace(/^recap_/, '');
            if (wk) recapNotes[wk] = r.lineup;
          }
        });
      }
    }
    if (matches.length > 0) {
      console.log(`Loaded ${matches.length} matches & ${Object.keys(recapNotes).length} recap notes from Supabase.`);
      return { matches, recapNotes };
    }
  } catch (err) {
    console.warn('Supabase fetch failed, falling back to admin-editor.html:', err.message);
  }

  // Fallback to local admin-editor.html seed
  const html = fs.readFileSync(path.join(ROOT, 'admin-editor.html'), 'utf8');
  const re = /\{ id: (\d+), competition: '([^']+)', date: '([^']*)', kickoffutc: '([^']*)', home: '([^']+)', away: '([^']+)', scoreh: (\d+), scorea: (\d+), status: '([^']+)'/g;
  const matches = [];
  let m;
  while ((m = re.exec(html))) {
    matches.push({ id: +m[1], comp: m[2], date: m[3], kickoffutc: m[4], home: m[5], away: m[6], sh: +m[7], sa: +m[8], status: m[9] });
  }
  return { matches, recapNotes: {} };
}

(async function main() {
  const { matches, recapNotes } = await loadFromSupabase();
  const FT = matches.filter(x => x.status === 'FT' && x.date).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const SCHED = matches.filter(x => x.status === 'Scheduled' && x.date).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);

  const clubsByComp = {};
  matches.forEach(x => {
    [x.home, x.away].forEach(c => { (clubsByComp[x.comp] = clubsByComp[x.comp] || new Set()).add(c); });
  });
  const compOf = {};
  Object.keys(clubsByComp).forEach(k => clubsByComp[k].forEach(c => { compOf[c] = k; }));

  function table(upTo, comp) {
    const t = {};
    const get = c => (t[c] = t[c] || { club: c, p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0 });
    (clubsByComp[comp] || []).forEach(c => get(c));
    FT.filter(x => x.comp === comp && (!upTo || x.date <= upTo)).forEach(x => {
      const h = get(x.home), a = get(x.away);
      h.p++; a.p++; h.gf += x.sh; h.ga += x.sa; a.gf += x.sa; a.ga += x.sh;
      if (x.sh > x.sa) { h.w++; a.l++; h.pts += 3; }
      else if (x.sh < x.sa) { a.w++; h.l++; a.pts += 3; }
      else { h.d++; a.d++; h.pts++; a.pts++; }
    });
    return Object.values(t).sort((a, b) => b.pts - a.pts || (b.gf - b.ga) - (a.gf - a.ga) || b.gf - a.gf || a.club.localeCompare(b.club));
  }

  const NAV = (active) => `
            <nav class="nav-links" id="nav-links" aria-label="Main navigation">
                <a href="/index.html">Match Centre</a>
                <a href="/recaps.html"${active === 'recaps' ? ' class="active"' : ''}>Weekly Recaps</a>
                <a href="/leagues.html">Leagues Guide</a>
                <a href="/clubs.html"${active === 'clubs' ? ' class="active"' : ''}>Clubs</a>
                <a href="/about.html">About</a>
                <a href="/contact.html">Contact</a>
            </nav>`;

  const FOOT = `
    <footer style="background-color: var(--bg-card, #0b1329); padding: 2.5rem 0; margin-top: 2rem; border-top: 1px solid rgba(255,255,255,0.08);">
        <div class="container" style="text-align: center;">
            <div style="margin-top: 0.5rem; display: flex; justify-content: center; gap: 1.5rem; flex-wrap: wrap; font-size:0.86rem;">
                <a href="/index.html" class="text-secondary">Match Centre</a>
                <a href="/recaps.html" class="text-secondary">Weekly Recaps</a>
                <a href="/leagues.html" class="text-secondary">Leagues Guide</a>
                <a href="/clubs.html" class="text-secondary">Clubs</a>
                <a href="/about.html" class="text-secondary">About Us</a>
                <a href="/contact.html" class="text-secondary">Contact Us</a>
                <a href="/privacy.html" class="text-secondary">Privacy Policy</a>
                <a href="/disclaimer.html" class="text-secondary">Disclaimer</a>
            </div>
            <p class="text-muted" style="margin-top: 1.5rem; font-size: 0.8rem;">&copy; 2026 MassavuSports. All rights reserved.</p>
        </div>
    </footer>
    <script>
        document.addEventListener('DOMContentLoaded', function () {
            var b = document.getElementById('mobile-menu-btn'), n = document.getElementById('nav-links');
            if (b && n) b.addEventListener('click', function () { n.classList.toggle('open'); });
        });
    </script>
    <!-- Adsterra Ad Units -->
    <div class="adsterra-banner-slot" style="display:flex;justify-content:center;margin:1.5rem auto;min-height:250px;">
        <script>
          atOptions = {
            'key' : 'bd9c2e0230a294675ebb648fa3ffa012',
            'format' : 'iframe',
            'height' : 250,
            'width' : 300,
            'params' : {}
          };
        </script>
        <script data-cfasync="false" src="https://bauval.org/22/bd9c2e0230a294675ebb648fa3ffa012"></script>
    </div>
    <script data-cfasync="false" src="https://bauval.org/14/e0bd44bbd555f1f09c43b59fd1c71bce"></script>
    <script data-cfasync="false" src="https://abscloud.org/1/c7020c7c6de4f2105c6bb683c494b2a4"></script>`;

  const CSS = `
        .guide-wrap { max-width: 980px; padding: 3rem 1.25rem 4rem; }
        .guide-card { background:#111c38; border:1px solid rgba(255,255,255,0.08); border-radius:14px; padding:1.7rem 1.6rem; margin-bottom:1.4rem; color:#cbd5e1; line-height:1.75; font-size:0.94rem; }
        .guide-card h2 { color:#facc15; font-size:1.15rem; margin-bottom:0.8rem; }
        .guide-card h3 { color:#fff; font-size:1.02rem; margin-bottom:0.4rem; display:flex; align-items:center; gap:0.55rem; }
        .guide-card h3 img { width:26px; height:26px; object-fit:contain; }
        .guide-card p { margin-bottom:0.8rem; }
        .guide-table { width:100%; border-collapse:collapse; margin:0.6rem 0 0.9rem; font-size:0.88rem; }
        .guide-table th, .guide-table td { text-align:left; padding:0.5rem 0.6rem; border-bottom:1px solid rgba(255,255,255,0.08); }
        .guide-table th { color:#facc15; }
        .club-card { background:#080e1e; border:1px solid rgba(255,255,255,0.07); border-radius:12px; padding:1.2rem 1.25rem; margin-bottom:1rem; }
        .club-meta { font-size:0.78rem; color:#94a3b8; margin-bottom:0.6rem; }
        .jump a { display:inline-block; margin:0 0.5rem 0.4rem 0; color:#facc15; font-size:0.85rem; }
        a.gold { color:#facc15; }`;

  function page({ title, desc, canonicalPath, active, body, extraHead = '', extraBody = '' }) {
    return `<!DOCTYPE html>
<html lang="en">

<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="description" content="${esc(desc)}">
    <meta name="robots" content="index, follow">
    <title>${esc(title)} | MassavuSports</title>
    <link rel="canonical" href="${SITE}${canonicalPath}">
    <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css">
    <link rel="stylesheet" href="/assets/css/style.css">
    <link rel="icon" type="image/x-icon" href="/favicon.ico">
    <!-- Google AdSense -->
    <meta name="google-adsense-account" content="ca-pub-7077047821404742">
    <script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-7077047821404742"
        crossorigin="anonymous"></script>${extraHead}
    <style>${CSS}
    </style>
</head>

<body>
    <header class="navbar">
        <div class="container">
            <a href="/index.html" class="logo">
                <img src="/assets/images/logo.png" alt="MassavuSports Logo" style="height: 35px; width: auto; object-fit: contain; margin-right: 8px;">
                Massavu<span>Sports</span>
            </a>${NAV(active)}
            <button class="mobile-menu-btn" id="mobile-menu-btn" aria-label="Toggle menu"><i class="fa-solid fa-bars"></i></button>
        </div>
    </header>
${body}
${FOOT}${extraBody}
</body>

</html>
`;
  }

  // ---------- club profiles ----------
  function resultFor(club, x) {
    const home = x.home === club;
    const gf = home ? x.sh : x.sa, ga = home ? x.sa : x.sh;
    return { r: gf > ga ? 'W' : gf < ga ? 'L' : 'D', gf, ga, opp: home ? x.away : x.home, home, date: x.date };
  }

  function blurb(club) {
    const comp = compOf[club];
    const tbl = table(null, comp);
    const row = tbl.find(r => r.club === club);
    const games = FT.filter(x => x.home === club || x.away === club).map(x => resultFor(club, x));
    const last = games.slice(-5);
    const form = last.map(g => g.r).join(' ');
    const upcoming = SCHED.filter(x => x.home === club || x.away === club);
    const next = upcoming[0];
    const parts = [];
    if (NOTES[club]) parts.push(NOTES[club]);
    else parts.push(`${club} compete in the ${comp}.`);
    if (row.p > 0) {
      const posTxt = comp === UPL ? ` (${ord(tbl.indexOf(row) + 1)} of ${tbl.length} in the UPL table)` : '';
      parts.push(`Across ${row.p} completed ${row.p === 1 ? 'match' : 'matches'} this season, they hold ${plural(row.pts, 'point')}${posTxt} with ${plural(row.w, 'win')}, ${plural(row.d, 'draw')} and ${plural(row.l, 'defeat')} (${row.gf} scored, ${row.ga} conceded).`);
      const lg = last[last.length - 1];
      parts.push(`Last result: ${lg.gf}-${lg.ga} ${lg.r === 'W' ? 'win' : lg.r === 'L' ? 'loss' : 'draw'} ${lg.home ? 'vs' : 'at'} ${lg.opp} on ${fmtShort(lg.date)} (recent form: ${form}).`);
    } else {
      parts.push(`No completed league result is recorded for them yet this season.`);
    }
    if (next) {
      parts.push(`Next fixture: ${next.home === club ? 'home vs ' + next.away : 'away at ' + next.home} on ${fmtShort(next.date)}.`);
    }
    return { text: parts.join(' '), row, games, next };
  }

  const allClubs = Object.keys(compOf).sort((a, b) => a.localeCompare(b));
  function clubCard(club) {
    const b = blurb(club);
    const logo = LOGOS[club] ? `<img src="/${LOGOS[club]}" alt="${esc(club)} crest" width="26" height="26">` : '<i class="fa-solid fa-shield" style="color:#facc15"></i>';
    const r = b.row;
    return `
            <article class="club-card" id="${slug(club)}">
                <h3>${logo} ${esc(club)}</h3>
                <div class="club-meta">${esc(compOf[club])} &middot; P${r.p} W${r.w} D${r.d} L${r.l} &middot; GF ${r.gf} GA ${r.ga} &middot; ${r.pts} pts</div>
                <p>${esc(b.text)}</p>
            </article>`;
  }

  function clubsPage() {
    const sections = [UPL, BIG].map(comp => {
      const list = allClubs.filter(c => compOf[c] === comp);
      return `
        <section class="guide-card">
            <h2>${esc(comp)} (${list.length} clubs)</h2>
            <p class="jump">${list.map(c => `<a href="#${slug(c)}">${esc(c)}</a>`).join(' ')}</p>
            ${list.map(clubCard).join('\n')}
        </section>`;
    }).join('\n');
    const body = `
    <main class="container guide-wrap">
        <h1 class="section-title">Ugandan Football Clubs Directory</h1>
        <p style="color:#94a3b8; max-width:760px; margin-bottom:1.4rem;">Profiles for all ${allClubs.length} clubs covered on MassavuSports, combining regional club context with live season records from our verified match database. Read the <a class="gold" href="/leagues.html">Leagues Guide</a> or browse our <a class="gold" href="/recaps.html">Weekly Recaps</a>.</p>
        ${sections}
        <section class="guide-card">
            <h2>About these profiles</h2>
            <p>Records are built from completed (full-time) matches only; postponed or vacated fixtures are not counted. If you spot a wrong score, or you represent a club and want to submit an official club history or crest, use the <a class="gold" href="/contact.html">Contact page</a>. MassavuSports is independent and not affiliated with FUFA or any club (see our <a class="gold" href="/disclaimer.html">Disclaimer</a>).</p>
        </section>
    </main>`;
    return page({
      title: 'Ugandan Football Clubs Directory: UPL & FUFA Big League',
      desc: `Profiles of all ${allClubs.length} clubs in the Uganda Premier League and FUFA Big League with regional context, live records, recent form and next fixtures.`,
      canonicalPath: '/clubs.html', active: 'clubs', body
    });
  }

  // ---------- weekly recaps ----------
  const weeks = {};
  FT.forEach(x => { const k = iso(mondayOf(x.date)); (weeks[k] = weeks[k] || []).push(x); });
  const weekKeys = Object.keys(weeks).sort();

  function autoEditorial(k, idx, ms, uplFull, endIso) {
    const fblMatches = ms.filter(x => x.comp === BIG);
    const uplMatches = ms.filter(x => x.comp === UPL);
    const leader = uplFull[0];
    const runnerUp = uplFull[1];
    const gap = leader && runnerUp ? leader.pts - runnerUp.pts : 0;

    const biggest = ms.slice().sort((a, b) => Math.abs(b.sh - b.sa) - Math.abs(a.sh - a.sa) || (b.sh + b.sa) - (a.sh + a.sa))[0];
    const awayWins = ms.filter(x => x.sa > x.sh);
    const draws = ms.filter(x => x.sh === x.sa);
    const highScoring = ms.slice().sort((a, b) => (b.sh + b.sa) - (a.sh + a.sa))[0];

    // Varied natural headline
    let headline = '';
    if (leader && leader.p > 0 && biggest && Math.abs(biggest.sh - biggest.sa) >= 2) {
      const winner = biggest.sh > biggest.sa ? biggest.home : biggest.away;
      headline = `${leader.club} lead the UPL as ${winner} impress in ${biggest.sh}-${biggest.sa} win`;
    } else if (leader && leader.p > 0 && awayWins.length > 0) {
      const aw = awayWins[0];
      headline = `${leader.club} hold top spot while ${aw.away} claim key road win at ${aw.home}`;
    } else if (highScoring) {
      headline = `${highScoring.home} ${highScoring.sh}-${highScoring.sa} ${highScoring.away} headlines Week ${idx + 1} action`;
    }

    const sentences = [];
    if (leader && leader.p > 0) {
      const gapText = gap === 0 && runnerUp ? `level on points with ${runnerUp.club}` : runnerUp ? `${gap} ${gap === 1 ? 'point' : 'points'} ahead of ${runnerUp.club}` : '';
      sentences.push(`${leader.club} finished the week at the summit of the Uganda Premier League on ${plural(leader.pts, 'point')}${gapText ? ' (' + gapText + ')' : ''} after ${plural(leader.p, 'match')}.`);
    }
    if (biggest && Math.abs(biggest.sh - biggest.sa) >= 2) {
      const wTeam = biggest.sh > biggest.sa ? biggest.home : biggest.away;
      const lTeam = biggest.sh > biggest.sa ? biggest.away : biggest.home;
      sentences.push(`${wTeam} delivered the week's most emphatic victory, defeating ${lTeam} ${biggest.sh}-${biggest.sa} on ${fmtShort(biggest.date)}.`);
    } else if (highScoring && (highScoring.sh + highScoring.sa) >= 3) {
      sentences.push(`Supporters saw plenty of attacking intent in ${highScoring.home} vs ${highScoring.away}, which finished ${highScoring.sh}-${highScoring.sa} on ${fmtShort(highScoring.date)}.`);
    }
    if (awayWins.length > 0) {
      const sampleAway = awayWins.slice(0, 2).map(x => `${x.away} (${x.sh}-${x.sa} at ${x.home})`).join(' and ');
      sentences.push(`Travelling sides showed real resilience, with ${awayWins.length === 1 ? 'a notable road victory for ' + sampleAway : 'away wins recorded by ' + sampleAway}.`);
    } else if (draws.length > 0) {
      sentences.push(`Tightly contested fixtures were a theme across the matchweek, with ${plural(draws.length, 'match')} finishing level.`);
    }
    if (fblMatches.length > 0) {
      const fblTop = fblMatches.slice().sort((a, b) => (b.sh + b.sa) - (a.sh + a.sa))[0];
      sentences.push(`In the FUFA Big League, ${fblMatches.length} ${fblMatches.length === 1 ? 'fixture was' : 'fixtures were'} completed, highlighted by ${fblTop.home} ${fblTop.sh}-${fblTop.sa} ${fblTop.away}.`);
    } else if (uplMatches.length > 0 && sentences.length < 3) {
      sentences.push(`All ${plural(uplMatches.length, 'result')} from the week have been verified and factored into the live league standings.`);
    }

    return { headline, commentary: sentences.join(' ') };
  }

  function recapPage(k, idx) {
    const start = toD(k), end = new Date(start.getTime() + 6 * DAY), endIso = iso(end);
    const ms = weeks[k];
    const goals = ms.reduce((s, x) => s + x.sh + x.sa, 0);
    const homeW = ms.filter(x => x.sh > x.sa).length, awayW = ms.filter(x => x.sa > x.sh).length, draws = ms.length - homeW - awayW;
    const margin = x => Math.abs(x.sh - x.sa);
    const biggest = ms.slice().sort((a, b) => margin(b) - margin(a) || (b.sh + b.sa) - (a.sh + a.sa))[0];
    const hiScore = ms.slice().sort((a, b) => (b.sh + b.sa) - (a.sh + a.sa))[0];
    const cleanSheets = ms.reduce((s, x) => s + (x.sa === 0 ? 1 : 0) + (x.sh === 0 ? 1 : 0), 0);
    const label = `${fmtShort(k)} – ${fmtShort(endIso)} ${end.getUTCFullYear()}`;
    const uplFull = table(endIso, UPL);
    const auto = autoEditorial(k, idx, ms, uplFull, endIso);
    const manualNote = recapNotes[k] || {};
    const note = {
      headline: manualNote.headline || auto.headline,
      commentary: manualNote.commentary || auto.commentary
    };
    const byComp = [UPL, BIG].map(comp => {
      const list = ms.filter(x => x.comp === comp);
      if (!list.length) return '';
      const rows = list.map(x => `<tr><td>${fmtShort(x.date)}</td><td>${esc(x.home)}</td><td><strong>${x.sh} - ${x.sa}</strong></td><td>${esc(x.away)}</td></tr>`).join('');
      return `<h3>${esc(comp)} results</h3>
            <table class="guide-table"><thead><tr><th>Date</th><th>Home</th><th>Score</th><th>Away</th></tr></thead><tbody>${rows}</tbody></table>`;
    }).join('\n');
    const upl = uplFull.slice(0, 5);
    const uplRows = upl.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.club)}</td><td>${r.p}</td><td>${r.w}-${r.d}-${r.l}</td><td>${r.gf - r.ga > 0 ? '+' : ''}${r.gf - r.ga}</td><td><strong>${r.pts}</strong></td></tr>`).join('');
    const nextFrom = iso(new Date(end.getTime() + DAY)), nextTo = iso(new Date(end.getTime() + 8 * DAY));
    const nx = SCHED.filter(x => x.date >= nextFrom && x.date <= nextTo);
    const nextRows = nx.slice(0, 14).map(x => `<tr><td>${fmtShort(x.date)}</td><td>${esc(x.home)} v ${esc(x.away)}</td><td>${esc(x.comp)}</td></tr>`).join('');
    const leader = upl[0];
    const intro = `${plural(ms.length, 'match')} were completed between ${fmtShort(k)} and ${fmtShort(endIso)}, producing ${plural(goals, 'goal')} (an average of ${(goals / ms.length).toFixed(2)} per game). Home sides won ${homeW}, away sides won ${awayW} and ${plural(draws, 'game')} ended level, with ${plural(cleanSheets, 'clean sheet')} kept.`;
    const highlight = `The widest margin of the week was ${esc(biggest.home)} ${biggest.sh}-${biggest.sa} ${esc(biggest.away)} (${esc(biggest.comp)}, ${fmtShort(biggest.date)}). ` +
      (hiScore !== biggest ? `The highest-scoring game was ${esc(hiScore.home)} ${hiScore.sh}-${hiScore.sa} ${esc(hiScore.away)}.` : `It was also the highest-scoring game of the week.`);
    const prev = idx > 0 ? weekKeys[idx - 1] : null, nxt = idx < weekKeys.length - 1 ? weekKeys[idx + 1] : null;
    const body = `
    <main class="container guide-wrap">
        <p style="font-size:0.85rem;"><a class="gold" href="/recaps.html">&larr; All weekly recaps</a></p>
        <h1 class="section-title">Week ${idx + 1} Recap: ${esc(note.headline || label)}</h1>
        <p style="color:#94a3b8; max-width:760px; margin-bottom:1.4rem;">Verified results, standout games and the table after every completed match from ${fmtShort(k)} to ${fmtShort(endIso)}.</p>
        ${note.commentary ? `<section class="guide-card"><h2>Editorial Matchday Notes</h2><p>${esc(note.commentary)}</p></section>` : ''}
        <section class="guide-card">
            <h2>The week in numbers</h2>
            <p>${intro}</p>
            <p>${highlight}</p>
        </section>
        <section class="guide-card">
            <h2>Results</h2>
            ${byComp}
        </section>
        ${upl.some(r => r.p) ? `<section class="guide-card">
            <h2>Uganda Premier League: top five after this week</h2>
            <p>${esc(leader.club)} ${idx === 0 ? 'lead' : 'led'} our table with ${plural(leader.pts, 'point')} from ${plural(leader.p, 'game')}.</p>
            <table class="guide-table"><thead><tr><th>#</th><th>Club</th><th>P</th><th>W-D-L</th><th>GD</th><th>Pts</th></tr></thead><tbody>${uplRows}</tbody></table>
            <p style="font-size:0.82rem;color:#94a3b8;">Table calculated from the completed matches in our database up to ${fmtShort(endIso)}. See the full live table in the <a class="gold" href="/index.html">Match Centre</a>.</p>
        </section>` : ''}
        <section class="guide-card">
            <h2>Looking ahead</h2>
            ${nx.length ? `<p>Fixtures scheduled for the following week:</p>
            <table class="guide-table"><thead><tr><th>Date</th><th>Match</th><th>Competition</th></tr></thead><tbody>${nextRows}</tbody></table>` : `<p>No fixtures are currently confirmed for the following week. Check the <a class="gold" href="/index.html">Match Centre</a> for updates.</p>`}
            <p>Clubs mentioned here have full profiles on the <a class="gold" href="/clubs.html">Clubs page</a>.</p>
        </section>
        <p style="font-size:0.9rem;">${prev ? `<a class="gold" href="/recaps/${prev}.html">&larr; Previous week</a>` : ''}${prev && nxt ? ' &nbsp;|&nbsp; ' : ''}${nxt ? `<a class="gold" href="/recaps/${nxt}.html">Next week &rarr;</a>` : ''}</p>
    </main>`;
    return page({
      title: `Week ${idx + 1} Recap (${label}): Uganda Football Results`,
      desc: `Uganda Premier League and FUFA Big League recap for ${label}: ${ms.length} results, ${goals} goals, standout games and the table.`,
      canonicalPath: `/recaps/${k}.html`, active: 'recaps', body
    });
  }

  function recapsIndex() {
    const items = weekKeys.map((k, i) => {
      const ms = weeks[k], end = iso(new Date(toD(k).getTime() + 6 * DAY));
      const goals = ms.reduce((s, x) => s + x.sh + x.sa, 0);
      const uplFull = table(end, UPL);
      const auto = autoEditorial(k, i, ms, uplFull, end);
      const manual = recapNotes[k] || {};
      const n = { headline: manual.headline || auto.headline, commentary: manual.commentary || auto.commentary };
      const title = n.headline ? `Week ${i + 1}: ${esc(n.headline)} (${fmtShort(k)} – ${fmtShort(end)})` : `Week ${i + 1}: ${fmtShort(k)} – ${fmtShort(end)}`;
      return `<li style="margin-bottom:0.85rem;"><a class="gold" href="/recaps/${k}.html"><strong>${title}</strong></a> &mdash; ${plural(ms.length, 'result')}, ${plural(goals, 'goal')}${n.commentary ? `<div style="font-size:0.84rem;color:#94a3b8;margin-top:0.2rem;">${esc(n.commentary)}</div>` : ''}</li>`;
    }).reverse().join('\n');
    const latest = weekKeys[weekKeys.length - 1];
    const body = `
    <main class="container guide-wrap">
        <h1 class="section-title">Weekly Matchday Recaps</h1>
        <p style="color:#94a3b8; max-width:760px; margin-bottom:1.4rem;">Every week of the season, summarised automatically from verified results: scorelines, standout games, the Premier League top five and upcoming fixtures. Start with the <a class="gold" href="/recaps/${latest}.html">latest recap</a>.</p>
        <section class="guide-card" id="liveLatestRecapCard" style="display:none;"></section>
        <section class="guide-card">
            <h2>All recaps</h2>
            <ul id="recapsIndexList" style="list-style:none;margin:0;padding:0;">${items}</ul>
        </section>
    </main>`;
    const liveSyncScript = `
    <script>
    (async function syncLiveRecaps() {
        try {
            var h = { apikey: '${SUPA_KEY}', Authorization: 'Bearer ${SUPA_KEY}' };
            var res = await fetch('${SUPA_URL}/rest/v1/massavu_matches?select=id,competition,kickoffutc,home,away,scoreh,scorea,status&status=eq.FT&limit=2000', { headers: h });
            if (!res.ok) return;
            var rows = await res.json();
            if (!Array.isArray(rows) || !rows.length) return;
            var notes = {};
            try {
                var nRes = await fetch('${SUPA_URL}/rest/v1/massavu_lineups?match_id=like.recap_*&select=*', { headers: h });
                if (nRes.ok) {
                    var nRows = await nRes.json();
                    nRows.forEach(function (r) { if (r && r.lineup) notes[r.lineup.weekMonday || String(r.match_id).replace(/^recap_/, '')] = r.lineup; });
                }
            } catch (e) {}
            var weeks = {};
            rows.forEach(function (r) {
                var ds = String(r.kickoffutc || '').slice(0, 10);
                if (!ds) return;
                var d = new Date(ds + 'T00:00:00Z');
                var dow = (d.getUTCDay() + 6) % 7;
                var mon = new Date(d.getTime() - dow * 86400000).toISOString().slice(0, 10);
                (weeks[mon] = weeks[mon] || []).push({ comp: r.competition, date: ds, home: r.home, away: r.away, sh: +r.scoreh || 0, sa: +r.scorea || 0 });
            });
            var keys = Object.keys(weeks).sort();
            if (!keys.length) return;
            var latest = keys[keys.length - 1];
            var ms = weeks[latest];
            var goals = ms.reduce(function (s, x) { return s + x.sh + x.sa; }, 0);
            var end = new Date(new Date(latest + 'T00:00:00Z').getTime() + 6 * 86400000).toISOString().slice(0, 10);
            var note = notes[latest] || {};
            var box = document.getElementById('liveLatestRecapCard');
            if (box) {
                var rowsHtml = ms.slice().sort(function (a, b) { return b.date.localeCompare(a.date); }).slice(0, 10)
                    .map(function (x) { return '<tr><td>' + x.date + '</td><td>' + x.home + '</td><td><strong>' + x.sh + ' - ' + x.sa + '</strong></td><td>' + x.away + '</td></tr>'; }).join('');
                box.innerHTML = '<h2>Latest Live Matchweek: ' + (note.headline || (latest + ' to ' + end)) + '</h2>' +
                    (note.commentary ? '<p>' + note.commentary + '</p>' : '') +
                    '<p>' + ms.length + ' completed matches &middot; ' + goals + ' goals scored.</p>' +
                    '<table class="guide-table"><thead><tr><th>Date</th><th>Home</th><th>Score</th><th>Away</th></tr></thead><tbody>' + rowsHtml + '</tbody></table>';
                box.style.display = 'block';
            }
        } catch (e) {}
    })();
    </script>`;
    return page({
      title: 'Weekly Matchday Recaps: Uganda Premier League & FUFA Big League',
      desc: 'Week-by-week recaps of Ugandan league football: verified results, standout games, table updates and upcoming fixtures.',
      canonicalPath: '/recaps.html', active: 'recaps', body, extraBody: liveSyncScript
    });
  }

  // ---------- update index.html static snapshot ----------
  function updateIndexHtml() {
    const idxPath = path.join(ROOT, 'index.html');
    let idxHtml = fs.readFileSync(idxPath, 'utf8');
    const totalGoals = FT.reduce((s, x) => s + x.sh + x.sa, 0);
    const uplTable = table(null, UPL);
    const fblTable = table(null, BIG);
    const uplLeader = uplTable[0] ? uplTable[0].club : 'BUL FC';
    const fblLeader = fblTable[0] ? fblTable[0].club : 'Paidha Black Angels';
    const todayIso = iso(new Date());

    idxHtml = idxHtml
      .replace(/<meta name="last-modified" content="[^"]*">/, `<meta name="last-modified" content="${todayIso}">`)
      .replace(/(<div class="kpi-val" id="kpiTotalMatches">)[^<]*(<\/div>)/, `$1${matches.length}$2`)
      .replace(/(<div class="kpi-val" id="kpiTotalGoals">)[^<]*(<\/div>)/, `$1${totalGoals}$2`)
      .replace(/(<div class="kpi-val" id="kpiUplLeader">)[^<]*(<\/div>)/, `$1${esc(uplLeader)}$2`)
      .replace(/(<div class="kpi-val" id="kpiFblLeader">)[^<]*(<\/div>)/, `$1${esc(fblLeader)}$2`);

    // Build latest 3 FT + next 2 upcoming Scheduled static fallback cards
    const recentFT = FT.slice(-3).reverse();
    const upcomingSched = SCHED.filter(m => m.date >= todayIso);
    const nextSched = (upcomingSched.length >= 2 ? upcomingSched : SCHED).slice(0, 2);
    const cardsHtml = [
      ...nextSched.map(m => `                    <div class="match-card">
                        <div class="mc-team home"><span class="mc-team-name">${esc(m.home)}</span></div>
                        <div class="mc-centre">
                            <div class="mc-kickoff">16:00</div><span class="mc-status status-scheduled">EAT</span>
                            <div class="mc-date-sub">${fmtShort(m.date)}</div>
                        </div>
                        <div class="mc-team away"><span class="mc-team-name">${esc(m.away)}</span></div>
                    </div>`),
      ...recentFT.map(m => `                    <div class="match-card">
                        <div class="mc-team home${m.sh > m.sa ? ' winner' : ''}"><span class="mc-team-name">${esc(m.home)}</span></div>
                        <div class="mc-centre">
                            <div class="mc-score">${m.sh} &ndash; ${m.sa}</div><span class="mc-status status-ft">FT</span>
                            <div class="mc-date-sub">${fmtShort(m.date)}</div>
                        </div>
                        <div class="mc-team away${m.sa > m.sh ? ' winner' : ''}"><span class="mc-team-name">${esc(m.away)}</span></div>
                    </div>`)
    ].join('\n');

    const latestWk = weekKeys[weekKeys.length - 1];
    const latestMs = weeks[latestWk] || [];
    const latestGoals = latestMs.reduce((s, x) => s + x.sh + x.sa, 0);
    const latestEnd = iso(new Date(toD(latestWk).getTime() + 6 * DAY));
    const latestAuto = autoEditorial(latestWk, weekKeys.length - 1, latestMs, uplTable, latestEnd);
    const latestNote = {
      headline: (recapNotes[latestWk] && recapNotes[latestWk].headline) || latestAuto.headline,
      commentary: (recapNotes[latestWk] && recapNotes[latestWk].commentary) || latestAuto.commentary
    };

    idxHtml = idxHtml.replace(
      /<div id="fixtures-container">[\s\S]*?<\/div>\s*<\/div>\s*<div id="panel-results"/,
      `<div id="fixtures-container">
                    <div class="match-group-header">
                        <div class="mgh-left"><span class="mgh-name">Uganda Premier League &amp; FUFA Big League &mdash; Latest Matchday</span></div>
                        <span class="mgh-count">${matches.length} season matches</span>
                    </div>
${cardsHtml}
                </div>
            </div>
            <div id="panel-results"`
    );

    const editorialBlock = `<section class="home-editorial-section"
                aria-label="Uganda Premier League and FUFA Big League Season Overview">
                <div class="league-guide-box">
                    <h3><i class="fa-solid fa-trophy"></i> 2026/27 Uganda Premier League &amp; FUFA Big League — Latest Matchday &amp; Standings</h3>
                    <p><strong>MassavuSports</strong> tracks all <strong>${matches.length} fixtures, ${FT.length} completed results (${totalGoals} goals scored)</strong>, and live standings across Uganda's top two divisions: the <strong>Uganda Premier League</strong> (currently led by <strong>${esc(uplLeader)}</strong> with ${uplTable[0] ? uplTable[0].pts : 0} pts) and the <strong>FUFA Big League</strong> (led by <strong>${esc(fblLeader)}</strong> with ${fblTable[0] ? fblTable[0].pts : 0} pts). All kickoff times are in <strong>East Africa Time (EAT, UTC+3)</strong>.</p>
                    <p><strong>Latest Matchweek (${fmtShort(latestWk)}):</strong> ${plural(latestMs.length, 'completed result')} producing ${plural(latestGoals, 'goal')}. ${latestNote.commentary ? esc(latestNote.commentary) + ' ' : ''}Read the full breakdown in our <a href="recaps/${latestWk}.html" style="color:#facc15;font-weight:700;">Week ${weekKeys.length} Recap</a>, explore all 31 team records in the <a href="clubs.html" style="color:#facc15;font-weight:700;">Clubs Directory</a>, or check how tables and tie-breakers work in the <a href="leagues.html" style="color:#facc15;font-weight:700;">Leagues Guide</a>.</p>
                </div>
            </section>`;

    idxHtml = idxHtml.replace(
      /<section class="home-editorial-section"[\s\S]*?<\/section>/,
      editorialBlock
    );

    fs.writeFileSync(idxPath, idxHtml);
  }

  // ---------- write ----------
  fs.mkdirSync(path.join(ROOT, 'recaps'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'clubs.html'), clubsPage());
  fs.writeFileSync(path.join(ROOT, 'recaps.html'), recapsIndex());
  weekKeys.forEach((k, i) => fs.writeFileSync(path.join(ROOT, 'recaps', k + '.html'), recapPage(k, i)));
  updateIndexHtml();

  const today = iso(new Date());
  const urls = [['/', 'daily', '1.0'], ['/about.html', 'monthly', '0.8'], ['/leagues.html', 'monthly', '0.8'], ['/clubs.html', 'weekly', '0.8'],
    ['/recaps.html', 'weekly', '0.8'], ...weekKeys.map(k => ['/recaps/' + k + '.html', 'monthly', '0.6']),
    ['/contact.html', 'monthly', '0.7'], ['/privacy.html', 'monthly', '0.5'], ['/disclaimer.html', 'monthly', '0.5']];
  fs.writeFileSync(path.join(ROOT, 'sitemap.xml'),
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map(u => `  <url>\n    <loc>${SITE}${u[0]}</loc>\n    <lastmod>${today}</lastmod>\n    <changefreq>${u[1]}</changefreq>\n    <priority>${u[2]}</priority>\n  </url>`).join('\n') + '\n</urlset>\n');

  console.log(`Parsed ${matches.length} matches (${FT.length} FT). Updated index.html, clubs.html, recaps.html, ${weekKeys.length} weekly recaps, sitemap.xml`);
})();
