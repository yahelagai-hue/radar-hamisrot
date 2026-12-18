// Bridge: gives the app the same window.claude.use(...) API it had inside Claude,
// backed by this site's own server (/api/ai, /api/db) and the browser.
(() => {
  const KEY = 'radar_secret';
  let secret = localStorage.getItem(KEY);
  if (!secret) { secret = crypto.randomUUID() + crypto.randomUUID(); localStorage.setItem(KEY, secret); }
  const pubId = crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
    .then(b => [...new Uint8Array(b)].slice(0, 16).map(x => x.toString(16).padStart(2, '0')).join(''));

  // ---------- AI ----------
  async function ai(messages, o = {}, json = false) {
    const r = await fetch('/api/ai', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages, webSearch: !!o.webSearch, json, effort: o.effort }),
    });
    if (!r.ok || !r.body) throw { code: r.status === 429 ? 'rate_limited' : 'error' };
    const rd = r.body.getReader(), dec = new TextDecoder();
    let buf = '', text = '', end = null;
    for (;;) {
      const { value, done } = await rd.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        if (ev.t === 'd') { text += ev.x; try { o.onText?.({ text }); } catch {} }
        else if (ev.t === 'end') end = ev;
        else if (ev.t === 'e') throw { code: ev.code };
      }
    }
    if (!end) throw { code: 'error' };
    return { text: end.text || text, sources: end.sources || [] };
  }
  function parseJSON(t) {
    let s = String(t || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    try { return JSON.parse(s); } catch {}
    const a = Math.min(...['[', '{'].map(c => { const i = s.indexOf(c); return i < 0 ? 1e9 : i; }));
    const b = Math.max(s.lastIndexOf(']'), s.lastIndexOf('}'));
    if (a < 1e9 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch {} }
    throw { code: 'bad_json' };
  }
  const sample = (p, o = {}) => ai(typeof p === 'string' ? [{ role: 'user', content: p }] : p, o, false);
  sample.json = async (p, o = {}) => parseJSON((await ai([{ role: 'user', content: p }], o, true)).text);

  // ---------- DB ----------
  const H = () => ({ 'x-radar-secret': secret });
  const snap = (data) => ({ exists: data !== null && data !== undefined, data: () => data, metadata: { fromCache: false } });
  const db = {
    doc(path) {
      const u = '/api/db?path=' + encodeURIComponent(path);
      return {
        async get() { const r = await fetch(u, { headers: H() }); if (!r.ok) throw { code: 'db_' + r.status }; return snap((await r.json()).data); },
        async set(data) { const r = await fetch(u, { method: 'PUT', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify(data) }); if (!r.ok) throw { code: 'db_' + r.status }; },
        async delete() { await fetch(u, { method: 'DELETE', headers: H() }); },
      };
    },
    collection(coll) {
      return {
        onSnapshot(cb, onErr) {
          let stop = false;
          const tick = async () => {
            try {
              const r = await fetch('/api/db?coll=' + encodeURIComponent(coll), { headers: H() });
              if (r.ok) { const { docs } = await r.json(); if (!stop) cb({ docs: docs.map(d => ({ id: d.id, data: () => d.data })) }); }
            } catch (e) { onErr?.(e); }
            if (!stop) setTimeout(tick, document.hidden ? 180000 : 60000);
          };
          tick();
          return () => { stop = true; };
        },
      };
    },
  };

  // ---------- voice, downloads ----------
  const tts = 'speechSynthesis' in window ? {
    speak(text) { return new Promise((res, rej) => { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = 'he-IL'; u.onend = res; u.onerror = () => rej({ code: 'error' }); speechSynthesis.speak(u); }); },
    stop() { speechSynthesis.cancel(); }, onState() {},
  } : null;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const dictation = SR ? (() => {
    let r = null, hp = () => {}, hf = () => {}, hs = () => {};
    return {
      onPartial(f) { hp = f; }, onFinal(f) { hf = f; }, onState(f) { hs = f; },
      start() {
        r = new SR(); r.lang = 'he-IL'; r.interimResults = true; r.continuous = true;
        let fin = '';
        r.onresult = e => { let part = ''; for (let i = e.resultIndex; i < e.results.length; i++) { const t = e.results[i][0].transcript; if (e.results[i].isFinal) fin += t + ' '; else part += t; } hp({ text: (fin + part).trim() }); if (!part) hf({ text: fin.trim() }); };
        r.onstart = () => hs({ state: 'listening' }); r.onend = () => hs({ state: 'idle', reason: 'stopped' });
        return new Promise((res, rej) => { r.onerror = e => rej({ code: e.error === 'not-allowed' ? 'not_granted' : 'error' }); try { r.start(); res(); } catch (e) { rej({ code: 'error' }); } });
      },
      async stop() { r?.stop(); },
    };
  })() : null;
  const downloads = {
    async save({ filename, data }) { const a = document.createElement('a'); a.href = URL.createObjectURL(data); a.download = filename; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); },
  };
  const user = { id: () => pubId };

  const caps = { sample, db, user, tts, dictation, downloads };
  window.claude = { use: async (n) => caps[n] ?? null };
})();
