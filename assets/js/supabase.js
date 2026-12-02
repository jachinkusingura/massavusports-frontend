/**
 * MassavuSports — Supabase Database Cloud Persistence Layer v4
 * Dynamically reads credentials from localStorage on every call.
 * Tables required:
 *   massavu_matches, massavu_standings, massavu_lineups
 */

window.MASSAVU_SUPABASE = (function () {

    // Default project URL & anon key — user can override via the Settings panel
    const DEFAULT_URL = 'https://enjwjpjuyeedqfintqzt.supabase.co';
    const DEFAULT_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVuandqcGp1eWVlZHFmaW50cXp0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzc2NTU0OTQsImV4cCI6MjA5MzIzMTQ5NH0.AY7tdZar9qmA0Cyd5FLQgn12nTBROKTGGtlkNv9szio';

    const STORAGE_KEYS = {
        MATCHES: 'massavu_match_results',
        STANDINGS: 'massavu_standings',
        LINEUPS: 'massavu_lineups'
    };

    /** Always reads credentials fresh from localStorage — falls back to hardcoded defaults */
    function getCreds() {
        let url = (localStorage.getItem('massavu_supa_url') || '').trim();
        let key = (localStorage.getItem('massavu_supa_key') || '').trim();

        if (!url || !url.startsWith('http')) {
            url = DEFAULT_URL;
            localStorage.setItem('massavu_supa_url', DEFAULT_URL);
        }
        if (!key || key.length < 50 || key.includes('your_')) {
            key = DEFAULT_KEY;
            localStorage.setItem('massavu_supa_key', DEFAULT_KEY);
        }
        return { url, key };
    }

    /** Core REST request helper — upserts so duplicate IDs are handled gracefully */
    async function request(table, payload) {
        const { url, key } = getCreds();
        if (!url || !key || key.length < 20) {
            console.warn('[MassavuSupa] No valid credentials — skipping cloud sync for', table);
            return false;
        }

        // PostgREST Fix: Ensure every object in a bulk array payload has 100% IDENTICAL keys
        let cleanPayload = payload;
        if (Array.isArray(payload) && payload.length > 0) {
            const masterKeys = new Set();
            payload.forEach(item => {
                if (item && typeof item === 'object') {
                    Object.keys(item).forEach(k => masterKeys.add(k));
                }
            });
            const keyList = Array.from(masterKeys);
            cleanPayload = payload.map(item => {
                const norm = {};
                keyList.forEach(k => {
                    const val = item ? item[k] : null;
                    norm[k] = (val !== undefined && val !== null) ? val : null;
                });
                return norm;
            });
        }

        const endpoint = `${url}/rest/v1/${table}`;
        try {
            const res = await fetch(endpoint, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'apikey': key,
                    'Authorization': `Bearer ${key}`,
                    'Prefer': `resolution=merge-duplicates,return=representation`
                },
                body: JSON.stringify(cleanPayload)
            });

            if (!res.ok) {
                const txt = await res.text();
                console.error(`[MassavuSupa] ❌ ${table} HTTP ${res.status}:`, txt);
            } else {
                console.log(`[MassavuSupa] ✅ ${table} sync HTTP ${res.status}`);
            }
            return res.ok;
        } catch (err) {
            console.error('[MassavuSupa] Network error on', table, err.message);
            return false;
        }
    }

    /** Normalize a raw match object from cloud or local into standard frontend structure */
    function normalizeMatch(m) {
        if (!m) return null;
        const homeName = m.home || m.homeTeam || '';
        const awayName = m.away || m.awayTeam || '';
        const scoreHVal = (m.scoreh !== undefined && m.scoreh !== null) ? Number(m.scoreh) : ((m.scoreH !== undefined && m.scoreH !== null) ? Number(m.scoreH) : (Number(m.homeScore) || 0));
        const scoreAVal = (m.scorea !== undefined && m.scorea !== null) ? Number(m.scorea) : ((m.scoreA !== undefined && m.scoreA !== null) ? Number(m.scoreA) : (Number(m.awayScore) || 0));
        const kickoff = (m.kickoffutc !== undefined && m.kickoffutc !== null) ? m.kickoffutc : ((m.kickoffUtc !== undefined && m.kickoffUtc !== null) ? m.kickoffUtc : '');
        const dateVal = m.date || (kickoff && kickoff.includes('T') ? kickoff.split('T')[0] : (kickoff && kickoff.length >= 10 ? kickoff.substring(0, 10) : ''));

        return {
            id: String(m.id),
            competition: m.competition || 'Uganda Premier League',
            date: dateVal,
            kickoffUtc: kickoff,
            kickoffutc: kickoff,
            status: m.status || 'Scheduled',
            home: homeName,
            homeTeam: homeName,
            away: awayName,
            awayTeam: awayName,
            scoreH: scoreHVal,
            scoreh: scoreHVal,
            homeScore: scoreHVal,
            scoreA: scoreAVal,
            scorea: scoreAVal,
            awayScore: scoreAVal
        };
    }

    /** Map frontend match object to exact Supabase database table schema */
    function toSupaMatchPayload(matchObj) {
        const homeName = matchObj.home || matchObj.homeTeam || '';
        const awayName = matchObj.away || matchObj.awayTeam || '';
        const scoreHVal = (matchObj.scoreH !== undefined && matchObj.scoreH !== null) ? Number(matchObj.scoreH) : ((matchObj.scoreh !== undefined && matchObj.scoreh !== null) ? Number(matchObj.scoreh) : (Number(matchObj.homeScore) || 0));
        const scoreAVal = (matchObj.scoreA !== undefined && matchObj.scoreA !== null) ? Number(matchObj.scoreA) : ((matchObj.scorea !== undefined && matchObj.scorea !== null) ? Number(matchObj.scorea) : (Number(matchObj.awayScore) || 0));
        const kickoff = (matchObj.kickoffUtc || matchObj.kickoffutc) || (matchObj.date && matchObj.date !== 'TBD' ? `${matchObj.date}T13:00:00Z` : '');

        return {
            id: String(matchObj.id),
            competition: matchObj.competition || 'Uganda Premier League',
            status: matchObj.status || 'Scheduled',
            home: homeName,
            away: awayName,
            scoreh: scoreHVal,
            scorea: scoreAVal,
            kickoffutc: kickoff
        };
    }

    return {
        getCreds: getCreds,
        normalizeMatch: normalizeMatch,

        /** Calculate standings live from completed (FT) match results */
        calculateStandings: function (compName, matchesList) {
            const standingsMap = {};
            if (!Array.isArray(matchesList)) return [];

            const ftMatches = matchesList.filter(m => {
                if (!m) return false;
                const isCompMatch = !compName || compName === 'ALL' || (m.competition && m.competition.toLowerCase().trim() === compName.toLowerCase().trim());
                const isFT = m.status === 'FT' || m.status === 'Completed';
                const homeName = (m.home || m.homeTeam || '').toLowerCase().trim();
                const awayName = (m.away || m.awayTeam || '').toLowerCase().trim();
                const isDummy = homeName.includes('omutaji') || homeName.includes('sheldon') || awayName.includes('omutaji') || awayName.includes('sheldon');
                return isCompMatch && isFT && !isDummy;
            });

            const dummy = ['omutaji', 'omutaji fc', 'ty sheldon', 'sheldon'];

            ftMatches.forEach(m => {
                const homeName = (m.home || m.homeTeam || '').trim();
                const awayName = (m.away || m.awayTeam || '').trim();
                if (!homeName || !awayName) return;
                if (dummy.some(d => homeName.toLowerCase().includes(d) || awayName.toLowerCase().includes(d))) return;

                const getLogo = (name, fallback) => {
                    if (fallback) return fallback;
                    if (typeof getTeamLogo === 'function') return getTeamLogo(name);
                    if (window.MASSAVU_GET_TEAM_LOGO && typeof window.MASSAVU_GET_TEAM_LOGO === 'function') return window.MASSAVU_GET_TEAM_LOGO(name);
                    return '';
                };

                if (!standingsMap[homeName]) {
                    standingsMap[homeName] = { name: homeName, logo: getLogo(homeName, m.homeLogo), played: 0, won: 0, draw: 0, lost: 0, gf: 0, ga: 0, gd: 0, pts: 0 };
                }
                if (!standingsMap[awayName]) {
                    standingsMap[awayName] = { name: awayName, logo: getLogo(awayName, m.awayLogo), played: 0, won: 0, draw: 0, lost: 0, gf: 0, ga: 0, gd: 0, pts: 0 };
                }

                const scoreH = Number((m.scoreH !== undefined && m.scoreH !== null) ? m.scoreH : ((m.scoreh !== undefined && m.scoreh !== null) ? m.scoreh : (m.homeScore || 0)));
                const scoreA = Number((m.scoreA !== undefined && m.scoreA !== null) ? m.scoreA : ((m.scorea !== undefined && m.scorea !== null) ? m.scorea : (m.awayScore || 0)));

                const home = standingsMap[homeName];
                const away = standingsMap[awayName];

                home.played += 1;
                away.played += 1;
                home.gf += scoreH;
                home.ga += scoreA;
                away.gf += scoreA;
                away.ga += scoreH;

                if (scoreH > scoreA) {
                    home.won += 1;
                    home.pts += 3;
                    away.lost += 1;
                } else if (scoreA > scoreH) {
                    away.won += 1;
                    away.pts += 3;
                    home.lost += 1;
                } else {
                    home.draw += 1;
                    home.pts += 1;
                    away.draw += 1;
                    away.pts += 1;
                }
            });

            const resultList = Object.values(standingsMap)
                .filter(t => t && t.name && !dummy.some(d => t.name.toLowerCase().includes(d)))
                .map(t => {
                    t.gd = t.gf - t.ga;
                    return t;
                });

            resultList.sort((a, b) => {
                if (b.pts !== a.pts) return b.pts - a.pts;
                if (b.gd !== a.gd) return b.gd - a.gd;
                if (b.gf !== a.gf) return b.gf - a.gf;
                return a.name.localeCompare(b.name);
            });

            return resultList.map((t, idx) => ({
                pos: idx + 1,
                team: { name: t.name, logo: t.logo, id: t.name.toLowerCase().replace(/[^a-z0-9]/g, '') },
                played: t.played,
                won: t.won,
                draw: t.draw,
                lost: t.lost,
                gf: t.gf,
                ga: t.ga,
                gd: t.gd,
                pts: t.pts
            }));
        },

        /** Filter matches by date string (YYYY-MM-DD) and competition */
        filterMatchesByDateAndComp: function (matchesList, targetDate, compName) {
            if (!Array.isArray(matchesList)) return [];
            return matchesList.filter(m => {
                if (!m) return false;
                const matchDate = m.date || (m.kickoffUtc ? m.kickoffUtc.split('T')[0] : '');
                const dateMatch = !targetDate || matchDate === targetDate;
                const compMatch = !compName || compName === 'ALL' || (m.competition && m.competition.toLowerCase().trim() === compName.toLowerCase().trim());
                return dateMatch && compMatch;
            });
        },

        /** Save (upsert) a single match fixture/result */
        saveMatch: async function (matchObj) {
            const matches = JSON.parse(localStorage.getItem(STORAGE_KEYS.MATCHES) || '[]');
            const normalized = normalizeMatch(matchObj);
            const idx = matches.findIndex(m => String(m.id) === String(normalized.id));
            if (idx >= 0) {
                matches[idx] = { ...matches[idx], ...normalized };
            } else {
                matches.unshift(normalized);
            }
            localStorage.setItem(STORAGE_KEYS.MATCHES, JSON.stringify(matches));

            const supaPayload = toSupaMatchPayload(normalized);
            return await request('massavu_matches', [supaPayload]);
        },

        /** Delete a single match fixture/result from cloud and local storage */
        deleteMatch: async function (matchId) {
            const { url, key } = getCreds();
            if (!url || !key || key.length < 20) {
                return false;
            }
            try {
                const endpoint = `${url}/rest/v1/massavu_matches?id=eq.${matchId}`;
                const res = await fetch(endpoint, {
                    method: 'DELETE',
                    headers: {
                        'apikey': key,
                        'Authorization': `Bearer ${key}`
                    }
                });
                return res.ok;
            } catch (err) {
                console.error('[MassavuSupa] Error deleting match from cloud:', err.message);
                return false;
            }
        },

        /** Save (upsert) league standings */
        saveStandings: async function (leagueName, standingsArray) {
            const standings = JSON.parse(localStorage.getItem(STORAGE_KEYS.STANDINGS) || '{}');
            standings[leagueName] = standingsArray;
            localStorage.setItem(STORAGE_KEYS.STANDINGS, JSON.stringify(standings));
            return await request('massavu_standings', { league: leagueName, data: standingsArray });
        },

        /** Save (upsert) competition */
        saveCompetition: async function (compObj) {
            const comps = JSON.parse(localStorage.getItem('massavu_competitions') || '[]');
            const idx = comps.findIndex(c => c.name === compObj.name);
            if (idx >= 0) comps[idx] = { ...comps[idx], ...compObj };
            else comps.unshift(compObj);
            localStorage.setItem('massavu_competitions', JSON.stringify(comps));
            return await request('massavu_competitions', compObj);
        },

        /** Delete competition */
        deleteCompetition: async function (compName) {
            const { url, key } = getCreds();
            if (!url || !key || key.length < 20) return false;
            try {
                const res = await fetch(`${url}/rest/v1/massavu_competitions?name=eq.${encodeURIComponent(compName)}`, {
                    method: 'DELETE',
                    headers: { 'apikey': key, 'Authorization': `Bearer ${key}` }
                });
                return res.ok;
            } catch (err) { return false; }
        },

        /** Save (upsert) team */
        saveTeam: async function (teamObj) {
            const teams = JSON.parse(localStorage.getItem('massavu_teams') || '[]');
            const idx = teams.findIndex(t => t.name === teamObj.name);
            if (idx >= 0) teams[idx] = { ...teams[idx], ...teamObj };
            else teams.unshift(teamObj);
            localStorage.setItem('massavu_teams', JSON.stringify(teams));
            return await request('massavu_teams', teamObj);
        },

        /** Delete team */
        deleteTeam: async function (teamName) {
            const { url, key } = getCreds();
            if (!url || !key || key.length < 20) return false;
            try {
                const res = await fetch(`${url}/rest/v1/massavu_teams?name=eq.${encodeURIComponent(teamName)}`, {
                    method: 'DELETE',
                    headers: { 'apikey': key, 'Authorization': `Bearer ${key}` }
                });
                return res.ok;
            } catch (err) { return false; }
        },


        /** Save a contact form message to Supabase cloud (stored in massavu_lineups with msg_ prefix) + localStorage */
        saveContactMessage: async function (msgObj) {
            const id = msgObj.id || ('msg_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
            const record = {
                id: id,
                name: (msgObj.name || '').trim(),
                email: (msgObj.email || '').trim(),
                subject: (msgObj.subject || 'General Inquiry').trim(),
                message: (msgObj.message || '').trim(),
                status: msgObj.status || 'Unread',
                createdAt: msgObj.createdAt || new Date().toISOString()
            };
            const list = JSON.parse(localStorage.getItem('massavu_contact_messages') || '[]');
            const idx = list.findIndex(x => String(x.id) === String(id));
            if (idx >= 0) list[idx] = record;
            else list.unshift(record);
            localStorage.setItem('massavu_contact_messages', JSON.stringify(list));

            return await request('massavu_lineups', { match_id: String(id), lineup: record });
        },

        /** Load all contact messages from Supabase cloud into localStorage */
        loadContactMessagesFromCloud: async function () {
            const { url, key } = getCreds();
            if (!url || !key || key.length < 20) return [];
            try {
                const res = await fetch(`${url}/rest/v1/massavu_lineups?match_id=like.msg_*&select=*`, {
                    headers: { 'apikey': key, 'Authorization': `Bearer ${key}` }
                });
                if (!res.ok) return JSON.parse(localStorage.getItem('massavu_contact_messages') || '[]');
                const rows = await res.json();
                const cloudMsgs = [];
                if (Array.isArray(rows)) {
                    rows.forEach(r => {
                        if (r && r.lineup && typeof r.lineup === 'object') {
                            cloudMsgs.push({ ...r.lineup, id: r.match_id });
                        }
                    });
                }
                const localMsgs = JSON.parse(localStorage.getItem('massavu_contact_messages') || '[]');
                const merged = [...cloudMsgs];
                localMsgs.forEach(lm => {
                    if (lm && lm.id && !merged.some(m => String(m.id) === String(lm.id))) {
                        merged.push(lm);
                    }
                });
                merged.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
                localStorage.setItem('massavu_contact_messages', JSON.stringify(merged));
                return merged;
            } catch (e) {
                return JSON.parse(localStorage.getItem('massavu_contact_messages') || '[]');
            }
        },

        /** Delete a contact message from Supabase cloud and localStorage */
        deleteContactMessage: async function (msgId) {
            const list = JSON.parse(localStorage.getItem('massavu_contact_messages') || '[]').filter(m => String(m.id) !== String(msgId));
            localStorage.setItem('massavu_contact_messages', JSON.stringify(list));
            const { url, key } = getCreds();
            if (!url || !key || key.length < 20) return false;
            try {
                const res = await fetch(`${url}/rest/v1/massavu_lineups?match_id=eq.${encodeURIComponent(msgId)}`, {
                    method: 'DELETE',
                    headers: { 'apikey': key, 'Authorization': `Bearer ${key}` }
                });
                return res.ok;
            } catch (e) { return false; }
        },

        /** Save a weekly recap editorial note to Supabase cloud (stored in massavu_lineups with recap_ prefix) + localStorage */
        saveRecapNote: async function (weekMonday, noteObj) {
            const key = String(weekMonday || '').trim();
            if (!key) return { ok: false, error: 'Missing week key' };
            const record = {
                weekMonday: key,
                headline: (noteObj.headline || '').trim(),
                commentary: (noteObj.commentary || '').trim(),
                updatedAt: new Date().toISOString()
            };
            const notes = JSON.parse(localStorage.getItem('massavu_recap_notes') || '{}');
            notes[key] = record;
            localStorage.setItem('massavu_recap_notes', JSON.stringify(notes));
            return await request('massavu_lineups', { match_id: 'recap_' + key, lineup: record });
        },

        /** Load all weekly recap editorial notes from Supabase cloud */
        loadRecapNotesFromCloud: async function () {
            const localNotes = JSON.parse(localStorage.getItem('massavu_recap_notes') || '{}');
            const { url, key } = getCreds();
            if (!url || !key || key.length < 20) return localNotes;
            try {
                const res = await fetch(`${url}/rest/v1/massavu_lineups?match_id=like.recap_*&select=*`, {
                    headers: { 'apikey': key, 'Authorization': `Bearer ${key}` }
                });
                if (!res.ok) return localNotes;
                const rows = await res.json();
                const merged = { ...localNotes };
                if (Array.isArray(rows)) {
                    rows.forEach(r => {
                        if (r && r.lineup && typeof r.lineup === 'object') {
                            const wk = r.lineup.weekMonday || String(r.match_id || '').replace(/^recap_/, '');
                            if (wk) merged[wk] = { ...r.lineup, weekMonday: wk };
                        }
                    });
                }
                localStorage.setItem('massavu_recap_notes', JSON.stringify(merged));
                return merged;
            } catch (e) {
                return localNotes;
            }
        },

        /** Save (upsert) team lineup for a match */
        saveLineup: async function (matchId, lineupData) {
            const lineups = JSON.parse(localStorage.getItem(STORAGE_KEYS.LINEUPS) || '{}');
            lineups[matchId] = lineupData;
            localStorage.setItem(STORAGE_KEYS.LINEUPS, JSON.stringify(lineups));
            return await request('massavu_lineups', { match_id: String(matchId), lineup: lineupData });
        },

        /** Load all matches from Supabase cloud into localStorage */
        loadMatchesFromCloud: async function () {
            const { url, key } = getCreds();
            if (!url || !key || key.length < 20) {
                console.warn('[MassavuSupa] No credentials available.');
                return false;
            }
            try {
                const res = await fetch(`${url}/rest/v1/massavu_matches?select=*&order=created_at.desc`, {
                    headers: { 'apikey': key, 'Authorization': `Bearer ${key}` }
                });
                if (!res.ok) {
                    const txt = await res.text();
                    console.error(`[MassavuSupa] ❌ loadMatchesFromCloud HTTP ${res.status}:`, txt);
                    return false;
                }
                const data = await res.json();
                if (Array.isArray(data)) {
                    const local = JSON.parse(localStorage.getItem(STORAGE_KEYS.MATCHES) || '[]');
                    const localById = {};
                    local.forEach(lm => { if (lm && lm.id !== undefined) localById[String(lm.id)] = lm; });
                    const normalizedList = data.map(row => {
                        const norm = normalizeMatch(row);
                        const loc = localById[String(norm.id)];
                        if (!norm.date && loc && loc.date) norm.date = loc.date;
                        return norm;
                    });
                    const merged = [...normalizedList];
                    local.forEach(lm => {
                        if (!merged.find(m => String(m.id) === String(lm.id))) merged.push(normalizeMatch(lm));
                    });
                    localStorage.setItem(STORAGE_KEYS.MATCHES, JSON.stringify(merged));
                    console.log(`[MassavuSupa] ✅ Loaded ${normalizedList.length} matches from cloud.`);
                }
                return true;
            } catch (e) {
                console.error('[MassavuSupa] loadMatchesFromCloud error:', e.message);
                return false;
            }
        },

        /** Load all standings from Supabase cloud into localStorage */
        loadStandingsFromCloud: async function () {
            const { url, key } = getCreds();
            if (!url || !key || key.length < 20) return false;
            try {
                const res = await fetch(`${url}/rest/v1/massavu_standings?select=*`, {
                    headers: { 'apikey': key, 'Authorization': `Bearer ${key}` }
                });
                if (!res.ok) return false;
                const rows = await res.json();
                if (Array.isArray(rows) && rows.length > 0) {
                    const standings = {};
                    rows.forEach(r => { standings[r.league] = r.data; });
                    localStorage.setItem(STORAGE_KEYS.STANDINGS, JSON.stringify(standings));
                }
                return true;
            } catch (e) {
                console.warn('[MassavuSupa] loadStandingsFromCloud error:', e.message);
                return false;
            }
        },

        /** Load all lineups from Supabase cloud into localStorage */
        loadLineupsFromCloud: async function () {
            const { url, key } = getCreds();
            if (!url || !key || key.length < 20) return false;
            try {
                const res = await fetch(`${url}/rest/v1/massavu_lineups?select=*`, {
                    headers: { 'apikey': key, 'Authorization': `Bearer ${key}` }
                });
                if (!res.ok) return false;
                const rows = await res.json();
                if (Array.isArray(rows) && rows.length > 0) {
                    const lineups = {};
                    rows.forEach(r => { lineups[String(r.match_id)] = r.lineup; });
                    localStorage.setItem(STORAGE_KEYS.LINEUPS, JSON.stringify(lineups));
                }
                return true;
            } catch (e) {
                console.warn('[MassavuSupa] loadLineupsFromCloud error:', e.message);
                return false;
            }
        },

        /** Push ALL local data to cloud */
        syncAllToCloud: async function () {
            const matches = JSON.parse(localStorage.getItem(STORAGE_KEYS.MATCHES) || '[]');
            const standings = JSON.parse(localStorage.getItem(STORAGE_KEYS.STANDINGS) || '{}');
            const lineups = JSON.parse(localStorage.getItem(STORAGE_KEYS.LINEUPS) || '{}');

            // Connectivity / Schema check with auto-repair
            let { url, key } = getCreds();
            try {
                let checkRes = await fetch(`${url}/rest/v1/massavu_matches?select=id&limit=1`, {
                    headers: { 'apikey': key, 'Authorization': `Bearer ${key}` }
                });
                if (!checkRes.ok && (checkRes.status === 401 || checkRes.status === 403)) {
                    // Auto-repair key
                    localStorage.setItem('massavu_supa_url', DEFAULT_URL);
                    localStorage.setItem('massavu_supa_key', DEFAULT_KEY);
                    url = DEFAULT_URL; key = DEFAULT_KEY;
                    checkRes = await fetch(`${url}/rest/v1/massavu_matches?select=id&limit=1`, {
                        headers: { 'apikey': key, 'Authorization': `Bearer ${key}` }
                    });
                }
                if (!checkRes.ok) {
                    return { ok: false, reason: 'tables_missing', status: checkRes.status };
                }
            } catch (e) {
                return { ok: false, reason: 'network_error', message: e.message };
            }

            let ok = true;

            if (matches.length > 0) {
                const cleanMatches = matches.map(toSupaMatchPayload);
                const r = await request('massavu_matches', cleanMatches);
                if (!r) ok = false;
            }

            for (const [league, data] of Object.entries(standings)) {
                const r = await request('massavu_standings', { league, data });
                if (!r) ok = false;
            }

            for (const [match_id, lineup] of Object.entries(lineups)) {
                const r = await request('massavu_lineups', { match_id: String(match_id), lineup });
                if (!r) ok = false;
            }

            return { ok: ok };
        },

        /** Pull ALL cloud data down into localStorage */
        pullAllFromCloud: async function () {
            const r1 = await this.loadMatchesFromCloud();
            const r2 = await this.loadStandingsFromCloud();
            const r3 = await this.loadLineupsFromCloud();
            return r1 && r2 && r3;
        },

        /** Test connectivity — returns { ok, status, message, needsTables } */
        testConnection: async function () {
            let { url, key } = getCreds();
            if (!url || !key || key.length < 20) {
                localStorage.setItem('massavu_supa_url', DEFAULT_URL);
                localStorage.setItem('massavu_supa_key', DEFAULT_KEY);
                url = DEFAULT_URL; key = DEFAULT_KEY;
            }
            try {
                let res = await fetch(`${url}/rest/v1/massavu_matches?select=id&limit=1`, {
                    headers: { 'apikey': key, 'Authorization': `Bearer ${key}` }
                });
                if (!res.ok && (res.status === 401 || res.status === 403)) {
                    // Auto-repair corrupted key in localStorage
                    localStorage.setItem('massavu_supa_url', DEFAULT_URL);
                    localStorage.setItem('massavu_supa_key', DEFAULT_KEY);
                    url = DEFAULT_URL; key = DEFAULT_KEY;
                    res = await fetch(`${url}/rest/v1/massavu_matches?select=id&limit=1`, {
                        headers: { 'apikey': key, 'Authorization': `Bearer ${key}` }
                    });
                }
                if (res.ok) {
                    return { ok: true, message: 'Connection successful! Supabase tables exist and cloud sync is ready.' };
                }
                if (res.status === 404 || res.status === 400 || res.status === 406) {
                    return {
                        ok: false,
                        status: res.status,
                        needsTables: true,
                        message: `Connected to Supabase ✅ but database tables do not exist yet (HTTP ${res.status}).`
                    };
                }
                const txt = await res.text();
                return { ok: false, status: res.status, message: `HTTP ${res.status}: ${txt}` };
            } catch (e) {
                return { ok: false, message: `Network error: ${e.message}` };
            }
        }
    };
})();

// Pre-populate inputs with saved or default credentials on load
(function prefillSupaCredentials() {
    const BAKED_URL = 'https://enjwjpjuyeedqfintqzt.supabase.co';
    const BAKED_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVuandqcGp1eWVlZHFmaW50cXp0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzc2NTU0OTQsImV4cCI6MjA5MzIzMTQ5NH0.AY7tdZar9qmA0Cyd5FLQgn12nTBROKTGGtlkNv9szio';
    if (typeof localStorage !== 'undefined') {
        if (!localStorage.getItem('massavu_supa_url')) localStorage.setItem('massavu_supa_url', BAKED_URL);
        if (!localStorage.getItem('massavu_supa_key')) localStorage.setItem('massavu_supa_key', BAKED_KEY);
    }
    if (typeof document !== 'undefined') {
        const urlEl = document.getElementById('supabaseUrlInput');
        const keyEl = document.getElementById('supabaseKeyInput');
        if (urlEl) urlEl.value = (typeof localStorage !== 'undefined' && localStorage.getItem('massavu_supa_url')) || BAKED_URL;
        if (keyEl) keyEl.value = (typeof localStorage !== 'undefined' && localStorage.getItem('massavu_supa_key')) || BAKED_KEY;
    }
})();
