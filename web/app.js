'use strict';
(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const num = value => Math.round(Number(value) || 0).toLocaleString('en-US');
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const pad2 = value => String(value).padStart(2, '0');

  const state = {
    snapshot: null,
    data: null,
    slides: [],
    index: 0,
    posterDone: false,
    selectedFiles: [],
    busy: false,
  };

  const ui = {
    setup: $('#setup'), experience: $('#experience'), generating: $('#generating'),
    form: $('#connect-form'), host: $('#host'), port: $('#port'), connectBtn: $('#connect-btn'),
    status: $('#status'), statusText: $('#status-text'), error: $('#error'),
    savedCard: $('#saved-card'), savedMeta: $('#saved-meta'), savedBtn: $('#btn-saved'),
    importInput: $('#import-input'), importPick: $('#import-pick'), importBtn: $('#import-btn'),
    importNames: $('#import-names'), importZone: $('.import-zone'),
    slidesEl: $('#slides'), progressEl: $('#progress'), curNum: $('#cur-num'), totalNum: $('#total-num'),
    prevBtn: $('#prev-btn'), nextBtn: $('#next-btn'), menuBtn: $('#menu-btn'),
    genTitle: $('#gen-title'), genBar: $('#gen-bar'), genSteps: $('#gen-steps'), toast: $('#toast'),
  };

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  function showToast(message, ms = 2400) {
    if (!ui.toast) return;
    ui.toast.textContent = message;
    ui.toast.classList.remove('hidden');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => ui.toast.classList.add('hidden'), ms);
  }

  async function api(path, options = {}) {
    let response;
    try {
      response = await fetch(path, {
        ...options,
        headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      });
    } catch (_) {
      throw new Error('The local Orbis Wrapped server is not answering. Restart it and reload this page.');
    }
    let body = null;
    try { body = await response.json(); } catch (_) { /* ignore */ }
    if (!response.ok || !body || body.ok === false) {
      throw new Error((body && body.error) || `Request failed (${response.status}).`);
    }
    return body;
  }

  function setBusy(busy, label) {
    state.busy = busy;
    ui.connectBtn.disabled = busy;
    ui.importBtn.disabled = busy || state.selectedFiles.length === 0;
    ui.savedBtn.disabled = busy;
    ui.connectBtn.querySelector('.btn-label').textContent = busy && label ? label : 'Connect to PS4';
    if (busy) {
      ui.status.classList.remove('hidden');
      ui.statusText.textContent = label || 'Working…';
    } else {
      ui.status.classList.add('hidden');
    }
  }

  function showError(message) {
    ui.error.textContent = message;
    ui.error.classList.remove('hidden');
  }

  function clearError() {
    ui.error.classList.add('hidden');
    ui.error.textContent = '';
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
      reader.readAsDataURL(file);
    });
  }

  // ---------- SETUP / STATUS ----------
  async function refreshStatus() {
    try {
      const status = await api('/api/status');
      if (status.has_snapshot && status.summary) {
        const s = status.summary;
        const unitLine = s.unit === 'seconds' ? 'seconds (validated)' : 'raw units';
        const totalLine = s.unit === 'seconds' ? fmtTime(s.total) : `${num(s.total)} raw units`;
        const when = s.created_at ? new Date(s.created_at).toLocaleString() : 'earlier';
        ui.savedMeta.innerHTML = `${esc(totalLine)} across ${num(s.stats_count)} titles · Top: ${esc(s.top_name || '—')}<br>Unit: ${esc(unitLine)} · saved ${esc(when)}${s.has_rpc ? ' · orbisRPC sessions included' : ''}`;
        ui.savedCard.classList.remove('hidden');
        try {
          const full = await api('/api/snapshot');
          if (full && full.snapshot) renderLanding(full.snapshot);
        } catch (_) { /* preview is optional */ }
      } else {
        ui.savedCard.classList.add('hidden');
      }
    } catch (_) { /* status is optional */ }
  }

  function loadSettings() {
    try {
      const host = localStorage.getItem('orbiswrapped-host');
      const port = localStorage.getItem('orbiswrapped-port');
      if (host) ui.host.value = host;
      if (port) ui.port.value = port;
    } catch (_) { /* storage may be disabled */ }
  }

  function saveSettings(host, port) {
    try {
      localStorage.setItem('orbiswrapped-host', host);
      localStorage.setItem('orbiswrapped-port', String(port));
    } catch (_) { /* ignore */ }
  }

  ui.form.addEventListener('submit', async event => {
    event.preventDefault();
    if (state.busy) return;
    clearError();
    const host = ui.host.value.trim();
    const port = Number(ui.port.value || 2121);
    if (!host) { showError('Enter the PS4 IP address.'); return; }
    if (!Number.isInteger(port) || port < 1 || port > 65535) { showError('FTP port must be between 1 and 65535.'); return; }
    saveSettings(host, port);
    setBusy(true, `Connecting to ${host}:${port}…`);
    try {
      const result = await api('/api/collect', { method: 'POST', body: JSON.stringify({ host, port }) });
      setBusy(false);
      await openSnapshot(result.snapshot, false);
    } catch (error) {
      setBusy(false);
      showError(error.message);
    }
  });

  ui.savedBtn.addEventListener('click', async () => {
    if (state.busy) return;
    clearError();
    setBusy(true, 'Loading saved recap…');
    try {
      const result = await api('/api/snapshot');
      setBusy(false);
      await openSnapshot(result.snapshot, true);
    } catch (error) {
      setBusy(false);
      showError(error.message);
    }
  });

  function updateImportSelection() {
    ui.importBtn.disabled = state.busy || state.selectedFiles.length === 0;
    if (!state.selectedFiles.length) {
      ui.importNames.textContent = '';
      return;
    }
    const names = state.selectedFiles.map(file => file.name);
    ui.importNames.textContent = `${names.length} file${names.length === 1 ? '' : 's'} selected: ${names.slice(0, 8).join(', ')}${names.length > 8 ? ` +${names.length - 8} more` : ''}`;
  }

  ui.importPick.addEventListener('click', () => ui.importInput.click());
  ui.importInput.addEventListener('change', () => {
    state.selectedFiles = [...ui.importInput.files];
    clearError();
    updateImportSelection();
  });

  ui.importZone.addEventListener('dragover', event => { event.preventDefault(); ui.importZone.classList.add('drag'); });
  ui.importZone.addEventListener('dragleave', () => ui.importZone.classList.remove('drag'));
  ui.importZone.addEventListener('drop', event => {
    event.preventDefault();
    ui.importZone.classList.remove('drag');
    state.selectedFiles = [...event.dataTransfer.files];
    clearError();
    updateImportSelection();
  });

  ui.importBtn.addEventListener('click', async () => {
    if (state.busy || !state.selectedFiles.length) return;
    clearError();
    setBusy(true, 'Reading selected files…');
    try {
      const files = [];
      for (const file of state.selectedFiles) {
        if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name} is too large.`);
        files.push({ name: file.name, data: await fileToBase64(file) });
      }
      setBusy(true, 'Building your Wrapped…');
      const result = await api('/api/import', { method: 'POST', body: JSON.stringify({ files }) });
      setBusy(false);
      state.selectedFiles = [];
      ui.importInput.value = '';
      updateImportSelection();
      await openSnapshot(result.snapshot, false);
    } catch (error) {
      setBusy(false);
      showError(error.message);
    }
  });

  // ---------- GENERATION OVERLAY ----------
  async function playGeneration(snapshot, quick) {
    const hasRpc = !!(snapshot.rpc && snapshot.rpc.sessions);
    const steps = quick
      ? ['Saved snapshot loaded', 'Aligning your story slides']
      : [
          'Snapshot saved locally',
          'Resolving game names & artwork',
          'Validating GoldHEN Time_Played unit',
          hasRpc ? 'Reading orbisRPC session ledger' : 'Checking for extra data sources',
          'Composing your Wrapped',
        ];
    ui.genTitle.textContent = quick ? 'Opening your saved Wrapped…' : 'Pulling your story together…';
    ui.genSteps.innerHTML = steps.map(step => `<li><span>${esc(step)}</span></li>`).join('');
    const items = $$('li', ui.genSteps);
    ui.genBar.style.width = '0%';
    ui.generating.classList.remove('hidden');
    ui.setup.classList.add('hidden');
    const perStep = quick ? 380 : 420;
    for (let i = 0; i < items.length; i++) {
      items[i].classList.add('active');
      await sleep(reduced() ? 40 : perStep);
      items[i].classList.remove('active');
      items[i].classList.add('done');
      ui.genBar.style.width = `${Math.round(((i + 1) / items.length) * 100)}%`;
    }
    await sleep(reduced() ? 60 : 420);
  }

  // ---------- FORMATTERS ----------
  function fmtTime(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    if (hours >= 1) return `${num(hours)}h ${pad2(minutes)}m`;
    if (total < 60) return `${total}s`;
    return `${minutes}m`;
  }
  function fmtAvg(seconds) { return fmtTime(Math.round(Number(seconds || 0) / 60) * 60); }
  function pct(value) { return `${Math.round(value * 100)}%`; }
  function hueFor(text) {
    let hash = 0;
    for (const ch of String(text)) hash = (hash * 31 + ch.charCodeAt(0)) % 360;
    return hash;
  }
  function initials(name) {
    const words = String(name || '?').replace(/[^A-Za-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return '? ';
    return (words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0]).toUpperCase();
  }
  function iconUrl(row) { return row && row.icon ? `/api/icon/${encodeURIComponent(row.title_id)}.png` : ''; }
  function artCard(row, extra = '') {
    const url = iconUrl(row);
    if (url) return `<div class="art-tile ${extra}"><img src="${url}" alt="${esc(row.name)} cover art" draggable="false"></div>`;
    return `<div class="art-tile ${extra}"><div class="art-fallback" style="--h:${hueFor(row.title_id || row.name)}"><span>${esc(initials(row.name))}</span></div></div>`;
  }
  function bgArt(row) {
    const url = iconUrl(row);
    return url ? `<div class="bg-art" style="background-image:url('${url}')"></div>` : '';
  }
  function fmtMetric(data, value) {
    return data.timeKnown ? fmtTime(value) : `${num(value)} raw units`;
  }
  function rpcName(data, item) {
    if (item && item.name && item.name !== item.title_id) return item.name;
    const match = data.rowsAll.find(row => row.title_id === (item && item.title_id));
    return (match && match.name) || (item && item.title_id) || 'Unknown title';
  }

  // ---------- DATA DERIVATION ----------
  function computePersona(m) {
    const topPct = m.topShare * 100;
    const launchedTitles = m.launched.length;
    const avg = m.avgLaunchMin;
    const explorer = Math.min(1, launchedTitles / 45) * 45 + Math.max(0, 1 - m.topShare / 0.35) * 40 + Math.min(1, m.rowsAll.length / 100) * 15;
    const devoted = Math.min(1, m.topShare / 0.5) * 95 + (m.top ? Math.min(1, m.top.starts / 120) * 8 : 0);
    const marathon = avg != null ? Math.min(1, avg / 90) * 70 + Math.min(1, (m.total / 3600) / 200) * 30 : 0;
    const sprinter = avg != null ? Math.max(0, Math.min(1, (45 - avg) / 45)) * 45 + Math.min(1, m.launches / 250) * 45 : 0;
    const scores = [
      { key: 'explorer', score: explorer },
      { key: 'devoted', score: devoted },
      { key: 'marathon', score: marathon },
      { key: 'sprinter', score: sprinter },
    ].sort((a, b) => b.score - a.score);
    const winner = scores[0].key;
    const chips = [];
    chips.push(`${m.rowsAll.length} titles in stats`);
    if (m.top) chips.push(`${Math.round(topPct)}% top-game share`);
    if (m.launches > 0) chips.push(`${num(m.launches)} launches`);
    if (avg != null) chips.push(`${Math.round(avg)} min avg per launch`);
    if (winner === 'explorer') {
      return {
        key: winner, name: 'THE CONSTELLATION', tagline: 'Wide orbit. Many worlds.',
        body: `You treat your library like a galaxy. ${launchedTitles} title${launchedTitles === 1 ? '' : 's'} logged a launch, and even your #1 game holds just ${Math.round(topPct)}% of your tracked playtime. You are here to explore, not to settle.`,
        chips,
      };
    }
    if (winner === 'devoted') {
      return {
        key: winner, name: 'THE GRAVITY WELL', tagline: 'One game keeps pulling you back.',
        body: `${m.top ? m.top.name : 'One title'} alone claims ${Math.round(topPct)}% of your tracked playtime. You do not need a huge rotation — you find the game you love and you go all the way in.`,
        chips,
      };
    }
    if (winner === 'marathon') {
      return {
        key: winner, name: 'THE SLOW ORBIT', tagline: 'You settle in for the long haul.',
        body: `Your average launch runs about ${Math.round(avg)} minutes. You don't dip in — you clear the evening, get comfortable, and let the session breathe.`,
        chips,
      };
    }
    if (winner === 'sprinter') {
      return {
        key: winner, name: 'THE PULSAR', tagline: 'In and out, at lightspeed.',
        body: `You average ${Math.round(avg)} minutes per launch across ${num(m.launches)} launches. Quick hits, constant motion, and a library that never stops rotating.`,
        chips,
      };
    }
    return {
      key: 'free', name: 'THE FREE ORBIT', tagline: 'Your own kind of rhythm.',
      body: 'No single pattern owns your playtime. You follow the mood, mix long nights with quick sessions, and keep your own orbit.',
      chips,
    };
  }

  function buildData(snapshot) {
    const unit = snapshot.unit === 'seconds' ? 'seconds' : 'raw';
    const timeKnown = unit === 'seconds';
    const metric = row => timeKnown ? Number(row.seconds != null ? row.seconds : row.raw) : Number(row.raw);
    const rowsAll = (snapshot.stats || []).map(row => ({ ...row, m: metric(row), starts: Number(row.starts || 0) }));
    const rows = rowsAll.filter(row => row.m > 0).sort((a, b) => b.m - a.m || a.name.localeCompare(b.name));
    const total = rows.reduce((sum, row) => sum + row.m, 0);
    const launches = rowsAll.reduce((sum, row) => sum + row.starts, 0);
    const launched = rowsAll.filter(row => row.starts > 0).sort((a, b) => b.starts - a.starts || b.m - a.m);
    const top = rows[0] || null;
    const second = rows[1] || null;
    const topShare = top && total ? top.m / total : 0;
    const withStarts = rows.filter(row => row.starts > 0);
    const launchTime = withStarts.reduce((sum, row) => sum + row.m, 0);
    const launchCount = withStarts.reduce((sum, row) => sum + row.starts, 0);
    const avgPerLaunch = timeKnown && launchCount ? launchTime / launchCount : null;
    const avgLaunchMin = avgPerLaunch ? avgPerLaunch / 60 : null;
    const byAvg = timeKnown ? [...withStarts].sort((a, b) => (b.m / b.starts) - (a.m / a.starts)) : [];
    const marathon = byAvg.find(row => row.starts >= 3) || byAvg[0] || null;
    const named = list => list.filter(row => row.name && row.name !== row.title_id);
    const rarePool = named(launched).filter(row => !timeKnown || row.m >= 300);
    const rareFrom = rarePool.length ? rarePool : (named(launched).length ? named(launched) : (launched.length ? launched : rows));
    const rare = [...rareFrom].sort((a, b) => a.m - b.m)[0];
    const neverLaunched = rowsAll.filter(row => row.starts === 0 && row.m > 0).length;
    const rpc = snapshot.rpc && snapshot.rpc.sessions ? snapshot.rpc : null;
    const data = {
      snapshot, unit, timeKnown, rowsAll, rows, total, launches, launched, top, second,
      topShare, withStarts, avgPerLaunch, avgLaunchMin, marathon, rare, neverLaunched, rpc,
    };
    data.persona = computePersona({ ...data, rowsAll, top, second, topShare, launched, total, rows, launches, avgLaunchMin });
    return data;
  }

  // ---------- SLIDE BUILDERS: OPENING / NUMBERS / MAIN / TOP 5 ----------
  function makeSlide(className, html, style = '') {
    const section = document.createElement('section');
    section.className = `slide ${className}`;
    if (style) section.setAttribute('style', style);
    const inner = document.createElement('div');
    inner.className = 'slide-inner';
    inner.innerHTML = html;
    // Hoist full-bleed background and ornament layers out of the scrollable inner.
    [...inner.children].forEach(child => {
      if (child.matches('.bg-art, .bg-glow, .cover-orb, .persona-orbits, .marquee, .rank-ghost')) {
        section.appendChild(child);
      }
    });
    section.appendChild(inner);
    return section;
  }

  function buildCover(data) {
    const rpcBadge = data.rpc ? ' + ORBISRPC' : '';
    const countLabel = `${data.rowsAll.length} titles`;
    return makeSlide('s-cover', `
      <div class="eyebrow anim" style="--d:0">PS4 GAMING RETROSPECTIVE · GOLDHEN LIFETIME</div>
      <h1 class="cover-title"><span class="anim wipe" style="--d:1">ORBIS</span><span class="anim wipe" style="--d:2">WRAPPED</span></h1>
      <p class="cover-sub anim" style="--d:3">Your PS4 story, unwrapped.<br><span>Real games. Real hours. No guesswork.</span></p>
      <div class="cover-cta anim" style="--d:4">
        <button class="btn btn-primary" type="button" data-action="next">Start the story <span class="btn-arrow">→</span></button>
        <span class="cover-hint">← → keys · swipe · click</span>
      </div>
      <div class="cover-foot anim" style="--d:5">ALL-TIME STATS · GOLDHEN${rpcBadge} · NOT YEARLY</div>
    `);
  }

  function buildNumbers(data) {
    let megaValue, megaUnit, sub;
    if (data.timeKnown) {
      const total = data.total;
      if (total >= 3600) {
        megaValue = Math.floor(total / 3600);
        megaUnit = 'HOURS';
        const days = (total / 86400).toFixed(1);
        sub = `${fmtTime(total)} tracked across your library — about ${days} full days of gaming.`;
      } else {
        megaValue = Math.max(1, Math.round(total / 60));
        megaUnit = 'MINUTES';
        sub = `${fmtTime(total)} tracked across your library.`;
      }
    } else {
      megaValue = Math.round(data.total);
      megaUnit = 'RAW UNITS';
      sub = 'Time_Played could not be validated to a time unit, so raw GoldHEN counters are shown.';
    }
    const chips = [
      { value: data.rowsAll.length, label: 'titles in your stats' },
      { value: data.launches, label: data.launches > 0 ? 'total launches' : 'launches recorded' },
      { value: data.launched.length, label: 'titles launched' },
    ];
    return makeSlide('s-numbers', `
      <div class="numbers-head">
        <div class="eyebrow anim" style="--d:0">01 — YOUR NUMBERS</div>
        <h2 class="big-statement anim" style="--d:1">Your controller put in<br>the hours. <em style="font-style:normal;color:#34d8ff">Here they are.</em></h2>
      </div>
      <div class="mega-row anim pop" style="--d:2">
        <span class="mega"><span data-count="${megaValue}" data-dur="1700">0</span></span>
        <span class="mega-unit">${megaUnit}</span>
      </div>
      <div class="mega-sub anim" style="--d:3">${esc(sub)}</div>
      ${data.timeKnown ? '' : '<div class="mega-note anim" style="--d:3">UNIT NOT VALIDATED · VALUES KEPT RAW FOR AUDIT</div>'}
      <div class="chip-grid">
        ${chips.map((chip, i) => `<div class="stat-chip anim" style="--d:${4 + i}"><strong><span data-count="${chip.value}" data-dur="1500">0</span></strong><small>${esc(chip.label)}</small></div>`).join('')}
      </div>
    `);
  }

  function buildMainGame(data) {
    const top = data.top;
    if (!top) return null;
    const kicker = data.topShare >= 0.25 ? 'THE ONE THAT OWNED YOUR CONSOLE' : 'YOUR #1 BY TRACKED PLAYTIME';
    return makeSlide('s-main', `${bgArt(top)}
      <div class="bg-glow"></div>
      <div class="eyebrow anim" style="--d:0">02 — YOUR MAIN GAME</div>
      <div class="main-grid">
        <div class="main-art anim pop" style="--d:1">${artCard(top)}</div>
        <div class="main-copy">
          <div class="kicker anim" style="--d:2">${kicker}</div>
          <h2 class="game-name anim" style="--d:3">${esc(top.name)}</h2>
          <div class="main-metric anim pop" style="--d:4">${esc(fmtMetric(data, top.m))}</div>
          <div class="main-meta anim" style="--d:5">${top.starts ? `${num(top.starts)} launches` : 'No launch count recorded'} · ${pct(data.topShare)} of your tracked playtime</div>
          <div class="main-id anim" style="--d:6">${esc(top.title_id)} · GoldHEN lifetime counter${data.timeKnown ? '' : ' · raw units'}</div>
        </div>
      </div>
    `);
  }

  function buildTopSlides(data) {
    const topFive = data.rows.slice(0, 5);
    if (topFive.length < 2) return [];
    const accents = ['#c8ff3d', '#34d8ff', '#ff2e88', '#ffb02e', '#9b6bff'];
    const slides = [];
    for (let i = topFive.length - 1; i >= 0; i--) {
      const row = topFive[i];
      const rank = i + 1;
      const accent = rank === 1 ? '#c8ff3d' : (accents[(i + 1) % accents.length] || '#34d8ff');
      const layout = rank % 2 === 0 ? 'layout-a' : 'layout-b';
      const width = data.top ? Math.max(4, Math.round((row.m / data.top.m) * 100)) : 100;
      const label = rank === 1 ? 'YOUR #1 GAME' : `COMING IN AT #${rank}`;
      slides.push(makeSlide(`s-rank ${layout} ${rank === 1 ? 'rank-one' : ''}`, `
        ${bgArt(row)}
        <div class="rank-ghost" aria-hidden="true">0${rank}</div>
        <div class="eyebrow anim" style="--d:0">YOUR TOP 5 · #${rank}</div>
        <div class="rank-layout">
          <div class="rank-art anim pop" style="--d:1">${artCard(row)}</div>
          <div class="rank-copy">
            <div class="rank-label anim" style="--d:2">${label}</div>
            <h2 class="rank-name anim" style="--d:3">${esc(row.name)}</h2>
            <div class="rank-metric anim pop" style="--d:4">${esc(fmtMetric(data, row.m))}</div>
            <div class="rank-meta anim" style="--d:5">${row.starts ? `${num(row.starts)} launches` : 'No launch count recorded'} · ${pct(row.m / data.total)} of all playtime</div>
            <div class="rank-bar anim" style="--d:6"><i style="width:${width}%"></i></div>
          </div>
        </div>
      `, `--accent:${accent}`));
    }
    return slides;
  }

  // ---------- SLIDE BUILDERS: OBSESSION / HABITS / CUTS / RPC / PERSONA / REVIEW / FINALE ----------
  function buildObsession(data) {
    const top = data.top;
    if (!top) return null;
    const share = data.topShare;
    const sharePct = Math.round(share * 100);
    let heading;
    if (share >= 0.3) heading = 'One game runs <em>your console</em>.';
    else if (share >= 0.12) heading = 'A clear favourite took <em>the crown</em>.';
    else heading = 'You spread the love <em>around</em>.';
    const rival = data.second ? ` The runner-up, <b>${esc(data.second.name)}</b>, sits at ${pct(data.second.m / top.m)} of the leader.` : '';
    const rest = Math.max(0, 100 - sharePct);
    return makeSlide('s-obsession', `
      <div class="eyebrow anim" style="--d:0">04 — YOUR GAMING OBSESSION</div>
      <div class="obs-grid">
        <div class="ring-wrap anim pop" style="--d:1">
          <svg class="ring-svg" viewBox="0 0 120 120" aria-hidden="true">
            <defs><linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#34d8ff"/><stop offset=".55" stop-color="#ff2e88"/><stop offset="1" stop-color="#ffb02e"/></linearGradient></defs>
            <circle class="ring-track" cx="60" cy="60" r="54"/>
            <circle class="ring-fill" cx="60" cy="60" r="54" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" data-p="${sharePct}"/>
          </svg>
          <div class="ring-center"><strong><span data-count="${sharePct}" data-dur="1500">0</span><small>%</small></strong><span class="ring-label">of playtime</span></div>
        </div>
        <div class="obs-copy">
          <h2 class="anim" style="--d:2">${heading}</h2>
          <p class="anim" style="--d:3"><b>${esc(top.name)}</b> pulled <b>${esc(fmtMetric(data, top.m))}</b> out of your tracked history.${rival}</p>
          <p class="anim" style="--d:4;margin-top:12px;font-size:.86rem;color:#8e98ba">${rest}% went to everything else in your library. Label: ${data.timeKnown ? 'GoldHEN lifetime playtime' : 'raw GoldHEN counter'}.</p>
        </div>
      </div>
    `);
  }

  function buildHabits(data) {
    if (!data.launches && !data.launched.length) return null;
    const cards = [];
    if (data.avgPerLaunch != null) {
      cards.push({ tag: 'AVERAGE PER LAUNCH', big: fmtAvg(data.avgPerLaunch), mid: false, sub: 'Derived from games that record launch counts.' });
    }
    if (data.launched.length) {
      const most = data.launched[0];
      cards.push({ tag: 'MOST LAUNCHED', big: most.name, mid: true, sub: `${num(most.starts)} launches${data.timeKnown ? ` · ${fmtTime(most.m)}` : ''}` });
    }
    cards.push({ tag: 'TITLES LAUNCHED', big: num(data.launched.length), mid: false, sub: `of ${num(data.rowsAll.length)} titles in your GoldHEN stats` });
    if (cards.length < 3) {
      cards.push({ tag: 'TOTAL TRACKED', big: fmtMetric(data, data.total), mid: true, sub: data.timeKnown ? 'GoldHEN lifetime counter' : 'Raw units — unit not validated' });
    }
    return makeSlide('s-habits', `
      <div class="marquee" aria-hidden="true"><div>LAUNCH · PLAY · REPEAT · LAUNCH · PLAY · REPEAT · LAUNCH · PLAY · REPEAT · LAUNCH · PLAY · REPEAT · </div></div>
      <div class="habit-head">
        <div class="eyebrow anim" style="--d:0">05 — HOW YOU PLAY</div>
        <h2 class="anim" style="--d:1">Your controller has a <span style="color:#c8ff3d">rhythm</span>.</h2>
      </div>
      <div class="habit-grid">
        ${cards.slice(0, 3).map((card, i) => `<div class="habit-card anim" style="--d:${2 + i}"><small>${esc(card.tag)}</small><div class="habit-big${card.mid ? ' mid' : ''}">${esc(card.big)}</div><div class="habit-sub">${esc(card.sub)}</div></div>`).join('')}
      </div>
    `);
  }

  function buildCuts(data) {
    const cards = [];
    if (data.timeKnown && data.marathon) {
      const m = data.marathon;
      cards.push({
        tag: 'MARATHON LAUNCH', big: fmtTime(m.m / m.starts),
        text: `Average per launch for <b>${esc(m.name)}</b> across ${num(m.starts)} launches.`,
      });
    }
    if (data.rare) {
      cards.push({
        tag: 'RARE FIND', big: data.rare.name,
        text: `<b>${esc(fmtMetric(data, data.rare.m))}</b> tracked${data.rare.starts ? ` · ${num(data.rare.starts)} launch${data.rare.starts === 1 ? '' : 'es'}` : ' · no launches recorded'}. The smallest footprint with a place in your stats.`,
      });
    }
    if (data.second) {
      cards.push({
        tag: 'THE GAP AT THE TOP', big: pct(data.second.m / data.top.m),
        text: `<b>${esc(data.second.name)}</b> reached that share of ${esc(data.top.name)}'s playtime.`,
      });
    }
    if (cards.length < 3 && data.neverLaunched > 0) {
      cards.push({ tag: 'UNTOUCHED LAUNCH', big: num(data.neverLaunched), text: 'titles have a GoldHEN time counter but never recorded a launch.' });
    }
    while (cards.length < 3) {
      cards.push({ tag: 'LIBRARY DEPTH', big: num(data.rowsAll.length), text: 'titles carry a GoldHEN stat on this profile.' });
    }
    return makeSlide('s-cuts', `
      <div class="cuts-head">
        <div class="eyebrow anim" style="--d:0">06 — DEEP CUTS & DISCOVERIES</div>
        <h2 class="anim" style="--d:1">The weird details in your library.</h2>
      </div>
      <div class="cuts-grid">
        ${cards.slice(0, 3).map((card, i) => `<div class="cut-card anim" style="--d:${2 + i}"><div><div class="cut-tag">${esc(card.tag)}</div><div class="cut-big">${esc(card.big)}</div></div><div class="cut-text">${card.text}</div></div>`).join('')}
      </div>
    `);
  }

  function buildRpc(data) {
    const rpc = data.rpc;
    if (!rpc) return null;
    const longest = rpc.longest || {};
    const longestName = rpcName(data, longest);
    return makeSlide('s-rpc', `
      <div class="rpc-head">
        <div class="eyebrow anim" style="--d:0">07 — RECORDED BY ORBISRPC</div>
        <h2 class="anim" style="--d:1">Your orbisRPC sessions.</h2>
        <div class="rpc-pill anim" style="--d:2">UNDATED · KEPT SEPARATE FROM LIFETIME TOTALS</div>
      </div>
      <div class="rpc-grid">
        <div class="rpc-stat anim" style="--d:3"><strong><span data-count="${Number(rpc.sessions) || 0}" data-dur="1500">0</span></strong><small>sessions recorded</small></div>
        <div class="rpc-stat anim" style="--d:4"><strong>${esc(fmtTime(rpc.total_seconds))}</strong><small>total recorded</small></div>
        <div class="rpc-stat anim" style="--d:5"><strong>${esc(fmtTime(rpc.average_seconds))}</strong><small>average session</small></div>
      </div>
      <div class="rpc-longest anim" style="--d:6">
        <div><div class="rl-label">LONGEST RECORDED SESSION</div><div class="rl-name">${esc(longestName)}</div></div>
        <div class="rl-time">${esc(fmtTime(longest.seconds || 0))}</div>
      </div>
      <div class="rpc-note anim" style="--d:7">${esc(rpc.note || 'orbisRPC sessions are undated.')} These are not added to your GoldHEN lifetime totals, so playtime is never counted twice.</div>
    `);
  }

  function buildPersona(data) {
    const p = data.persona;
    return makeSlide('s-persona', `
      <div class="persona-orbits" aria-hidden="true"><span></span><span></span><span></span><span></span></div>
      <div class="persona-copy">
        <div class="eyebrow anim" style="--d:0">08 — YOUR GAMING PERSONALITY</div>
        <div class="persona-name anim wipe" style="--d:1">${esc(p.name)}</div>
        <div class="persona-tagline anim" style="--d:2">${esc(p.tagline)}</div>
        <p class="persona-body anim" style="--d:3">${esc(p.body)}</p>
        <div class="trait-row anim" style="--d:4">
          ${p.chips.map(chip => `<span class="trait">${esc(chip)}</span>`).join('')}
        </div>
      </div>
    `);
  }

  function buildReview(data) {
    const rows = [
      ['Total tracked', fmtMetric(data, data.total) + (data.timeKnown ? '' : '')],
      ['Titles in stats', num(data.rowsAll.length)],
      ['Total launches', data.launches > 0 ? num(data.launches) : 'Not recorded'],
      ['Main game', data.top ? data.top.name : 'None'],
      ['Personality', data.persona.name],
    ];
    if (data.avgPerLaunch != null) rows.splice(3, 0, ['Average per launch', fmtAvg(data.avgPerLaunch)]);
    const unitNote = data.timeKnown
      ? 'Time_Played passed the unit check, so GoldHEN counters are shown as hours.'
      : 'Time_Played could not be validated to one unit, so raw counters are shown without conversion.';
    return makeSlide('s-review', `
      <div class="review-head">
        <div class="eyebrow anim" style="--d:0">09 — THE RECAP</div>
        <h2 class="anim" style="--d:1">Your all-time story so far.</h2>
      </div>
      <div class="review-grid">
        <div class="review-list anim" style="--d:2">
          ${rows.map(([label, value], i) => `<div class="review-row"><span>${esc(label)}</span><strong class="${i === 0 ? 'accent' : ''}">${esc(value)}</strong></div>`).join('')}
        </div>
        <div class="review-side">
          <div class="review-card anim" style="--d:3">
            <div class="rc-label">TOP GAME SHARE</div>
            <div class="rc-value">${pct(data.topShare)}</div>
            <div class="rc-sub">${data.top ? `${esc(data.top.name)} · ${esc(fmtMetric(data, data.top.m))}` : ''}</div>
          </div>
          <div class="review-card anim" style="--d:4">
            <div class="rc-label">ORBIS ARCHETYPE</div>
            <div class="rc-value" style="font-size:clamp(1.3rem,2.3vw,2.3rem)">${esc(data.persona.name)}</div>
            <div class="rc-sub">${esc(data.persona.tagline)}</div>
          </div>
          <div class="callout anim" style="--d:5"><b>No dates, no guesswork.</b> GoldHEN stat files hold lifetime counters, and orbisRPC's current ledger stores durations without dates. So this is your <b>all-time</b> Wrapped — not a 2026-only recap. ${esc(unitNote)}</div>
          ${(data.snapshot.warnings || []).length ? `<div class="callout anim" style="--d:6;border-left-color:#ffb02e;background:rgba(255,176,46,.07)"><b>Data notes.</b> ${esc((data.snapshot.warnings || []).slice(0, 3).join(' '))}</div>` : ''}
        </div>
      </div>
    `);
  }

  function buildFinale(data) {
    return makeSlide('s-finale', `
      <div class="eyebrow anim" style="--d:0">10 — THE FINALE</div>
      <div class="finale-grid">
        <div class="finale-copy">
          <h2 class="anim" style="--d:1">Made to be posted.</h2>
          <p class="anim" style="--d:2">Your recap poster is ready at 1080 × 1350. Download it, share it, or run the story again.</p>
          <div class="finale-actions anim" style="--d:3">
            <button id="download-poster" class="btn btn-primary" type="button">Download PNG <span class="btn-arrow">↓</span></button>
            <button id="copy-caption" class="btn btn-ghost" type="button">Copy caption</button>
            <button id="replay-btn" class="btn btn-ghost" type="button">Replay ↺</button>
          </div>
          <div class="finale-note">1080 × 1350 · saved locally · no data uploaded</div>
        </div>
        <div class="poster-wrap anim pop" style="--d:2">
          <div class="poster-frame">
            <canvas id="poster" width="1080" height="1350" aria-label="Orbis Wrapped poster"></canvas>
            <span class="poster-badge">READY TO SHARE</span>
          </div>
        </div>
      </div>
    `);
  }

  function buildSlides(data) {
    const slides = [];
    slides.push(buildCover(data));
    if (data.rows.length) {
      slides.push(buildNumbers(data));
      const main = buildMainGame(data); if (main) slides.push(main);
      slides.push(...buildTopSlides(data));
      const obsession = buildObsession(data); if (obsession) slides.push(obsession);
    }
    const habits = buildHabits(data); if (habits) slides.push(habits);
    const cuts = data.rows.length ? buildCuts(data) : null; if (cuts) slides.push(cuts);
    const rpc = buildRpc(data); if (rpc) slides.push(rpc);
    slides.push(buildPersona(data));
    slides.push(buildReview(data));
    slides.push(buildFinale(data));
    return slides.filter(Boolean);
  }

  // ---------- POSTER CANVAS (1080 x 1350) ----------
  function loadImage(url) {
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }
  function roundRectPath(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }
  function fitFont(ctx, text, maxWidth, size, minSize, weight, family) {
    let current = size;
    do {
      ctx.font = `${weight} ${current}px ${family}`;
      if (ctx.measureText(text).width <= maxWidth) break;
      current -= 2;
    } while (current > minSize);
    return current;
  }
  function ellipsize(ctx, text, maxWidth) {
    if (ctx.measureText(text).width <= maxWidth) return text;
    let out = text;
    while (out.length > 1 && ctx.measureText(out + '…').width > maxWidth) out = out.slice(0, -1);
    return out.trimEnd() + '…';
  }
  function drawCoverImage(ctx, img, row, x, y, size, radius) {
    ctx.save();
    roundRectPath(ctx, x, y, size, size, radius);
    ctx.clip();
    if (img) {
      const scale = Math.max(size / img.width, size / img.height);
      const dw = img.width * scale, dh = img.height * scale;
      ctx.drawImage(img, x + (size - dw) / 2, y + (size - dh) / 2, dw, dh);
    } else {
      const hue = hueFor(row.title_id || row.name);
      const grad = ctx.createLinearGradient(x, y, x + size, y + size);
      grad.addColorStop(0, `hsl(${hue} 92% 56%)`);
      grad.addColorStop(0.6, `hsl(${(hue + 70) % 360} 88% 42%)`);
      grad.addColorStop(1, '#080b20');
      ctx.fillStyle = grad;
      ctx.fillRect(x, y, size, size);
      ctx.fillStyle = 'rgba(255,255,255,.92)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `400 ${Math.round(size * 0.34)}px 'Archivo Black', Impact, sans-serif`;
      ctx.fillText(initials(row.name), x + size / 2, y + size / 2 + 2);
    }
    ctx.restore();
    ctx.save();
    roundRectPath(ctx, x, y, size, size, radius);
    ctx.strokeStyle = 'rgba(255,255,255,.16)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }

  async function renderPoster(data, canvas) {
    if (!canvas || !data) return;
    try { await document.fonts.ready; } catch (_) { /* ignore */ }
    const W = canvas.width, H = canvas.height;
    const ctx = canvas.getContext('2d');
    const pad = 68;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#0b0b0d'; ctx.fillRect(0, 0, W, H);
    // dot grid + poster bands
    ctx.fillStyle = 'rgba(242,239,230,.08)';
    for (let gx = 16; gx < W; gx += 32) {
      for (let gy = 16; gy < H; gy += 32) ctx.fillRect(gx, gy, 2, 2);
    }
    ctx.fillStyle = '#0070d2'; ctx.fillRect(W - 18, 0, 18, H);
    ctx.fillStyle = '#d9ff45'; ctx.fillRect(0, H - 10, W - 18, 10);
    ctx.save();
    ctx.translate(W - 88, 250); ctx.rotate(Math.PI / 4);
    ctx.fillStyle = '#063b8f'; ctx.fillRect(-64, -64, 128, 128);
    ctx.restore();
    // header
    ctx.textBaseline = 'alphabetic';
    ctx.save();
    ctx.translate(pad + 12, 82); ctx.rotate(Math.PI / 4);
    ctx.fillStyle = '#0070d2'; ctx.fillRect(-9, -9, 18, 18);
    ctx.restore();
    ctx.fillStyle = '#f2efe6'; ctx.textAlign = 'left';
    ctx.font = "700 26px 'Space Grotesk', sans-serif";
    ctx.fillText('ORBIS WRAPPED', pad + 34, 91);
    ctx.font = "700 18px 'JetBrains Mono', monospace";
    const pill = 'ALL-TIME RECAP';
    const pillW = ctx.measureText(pill).width + 36;
    ctx.strokeStyle = 'rgba(242,239,230,.34)'; ctx.lineWidth = 2;
    roundRectPath(ctx, W - pad - 18 - pillW, 58, pillW, 46, 10); ctx.stroke();
    ctx.fillStyle = '#d9ff45'; ctx.textAlign = 'center';
    ctx.fillText(pill, W - pad - 18 - pillW / 2, 87);
    // headline
    ctx.textAlign = 'left';
    ctx.fillStyle = '#d9ff45'; ctx.font = "700 22px 'JetBrains Mono', monospace";
    ctx.fillText('YOUR PS4 STORY, UNWRAPPED.', pad, 196);
    const totalText = data.timeKnown ? fmtTime(data.total) : num(data.total);
    ctx.fillStyle = '#f2efe6';
    fitFont(ctx, totalText, W - pad * 2 - 24, 150, 70, '400', "'Archivo Black', Impact, sans-serif");
    ctx.fillText(totalText, pad - 4, 356);
    ctx.fillStyle = '#d9ff45';
    ctx.font = "700 24px 'JetBrains Mono', monospace";
    ctx.fillText(data.timeKnown ? 'TOTAL PLAYTIME · GOLDHEN LIFETIME' : 'RAW TIME_PLAYED UNITS · UNIT NOT VALIDATED', pad, 404);
    ctx.fillStyle = '#b9b6aa'; ctx.font = "600 32px 'Space Grotesk', sans-serif";
    const subline = `${num(data.rowsAll.length)} titles · ${num(data.launches)} launches`;
    fitFont(ctx, subline, W - pad * 2, 32, 20, '600', "'Space Grotesk', sans-serif");
    ctx.fillText(subline, pad, 456);
    ctx.strokeStyle = 'rgba(242,239,230,.18)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(pad, 492); ctx.lineTo(W - pad - 18, 492); ctx.stroke();
    // top 3
    ctx.fillStyle = '#b9b6aa'; ctx.font = "700 20px 'JetBrains Mono', monospace";
    ctx.fillText('YOUR TOP 3', pad, 536);
    const top3 = data.rows.slice(0, 3);
    const images = await Promise.all(top3.map(row => iconUrl(row) ? loadImage(iconUrl(row)) : Promise.resolve(null)));
    let y = 562;
    top3.forEach((row, i) => {
      ctx.fillStyle = 'rgba(242,239,230,.14)';
      ctx.textAlign = 'left';
      ctx.font = "400 78px 'Archivo Black', Impact, sans-serif";
      ctx.fillText(`0${i + 1}`, pad, y + 80);
      drawCoverImage(ctx, images[i], row, pad + 96, y + 8, 104, 20);
      ctx.fillStyle = '#f2efe6';
      ctx.textAlign = 'left';
      fitFont(ctx, row.name, W - pad - 18 - (pad + 220), 40, 24, '700', "'Space Grotesk', sans-serif");
      ctx.fillText(ellipsize(ctx, row.name, W - pad - 18 - (pad + 220)), pad + 220, y + 48);
      const meta = `${data.timeKnown ? fmtTime(row.m) : `${num(row.m)}u`}${row.starts ? ` · ${num(row.starts)} launches` : ''}`;
      ctx.fillStyle = i === 0 ? '#d9ff45' : '#66b3ff';
      fitFont(ctx, meta, W - pad - 18 - (pad + 220), 30, 18, '700', "'Space Grotesk', sans-serif");
      ctx.fillText(meta, pad + 220, y + 92);
      const barW = W - pad - 18 - (pad + 220);
      ctx.fillStyle = 'rgba(242,239,230,.12)'; roundRectPath(ctx, pad + 220, y + 112, barW, 7, 3); ctx.fill();
      const ratio = data.top ? clamp(row.m / data.top.m, 0, 1) : 0;
      ctx.fillStyle = i === 0 ? '#d9ff45' : '#0070d2'; roundRectPath(ctx, pad + 220, y + 112, Math.max(8, barW * ratio), 7, 3); ctx.fill();
      y += 148;
    });
    ctx.strokeStyle = 'rgba(242,239,230,.18)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(pad, 1078); ctx.lineTo(W - pad - 18, 1078); ctx.stroke();
    // personality
    ctx.fillStyle = '#d9ff45'; ctx.font = "700 20px 'JetBrains Mono', monospace";
    ctx.fillText('YOUR GAMING PERSONALITY', pad, 1124);
    const pname = data.persona.name;
    ctx.textAlign = 'left';
    fitFont(ctx, pname, W - pad * 2 - 24, 68, 36, '400', "'Archivo Black', Impact, sans-serif");
    ctx.fillStyle = '#d9ff45';
    ctx.fillText(pname, pad, 1208);
    ctx.fillStyle = '#b9b6aa';
    fitFont(ctx, data.persona.tagline, W - pad * 2 - 24, 28, 18, '600', "'Space Grotesk', sans-serif");
    ctx.fillText(ellipsize(ctx, data.persona.tagline, W - pad * 2 - 24), pad, 1252);
    // footer
    ctx.fillStyle = '#7c7a72'; ctx.font = "700 17px 'JetBrains Mono', monospace";
    ctx.fillText('GOLDHEN STATS + APP.DB · LOCAL ONLY', pad, 1314);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#d9ff45';
    ctx.fillText('NO DATA UPLOADED', W - pad - 28, 1314);
    ctx.textAlign = 'left';
  }

  async function ensurePoster() {
    if (state.posterDone || !state.data) return;
    const canvas = $('#poster', ui.slidesEl);
    if (!canvas) return;
    state.posterDone = true;
    state.posterPromise = renderPoster(state.data, canvas).catch(() => { state.posterDone = false; });
    await state.posterPromise;
  }

  function downloadPoster() {
    const canvas = $('#poster', ui.slidesEl);
    if (!canvas) return;
    const save = url => {
      const link = document.createElement('a');
      link.href = url; link.download = 'orbis-wrapped.png';
      document.body.appendChild(link); link.click(); link.remove();
    };
    if (canvas.toBlob) {
      canvas.toBlob(blob => {
        if (!blob) { save(canvas.toDataURL('image/png')); return; }
        const url = URL.createObjectURL(blob); save(url); setTimeout(() => URL.revokeObjectURL(url), 4000);
      }, 'image/png');
    } else save(canvas.toDataURL('image/png'));
  }

  function captionText(data) {
    const total = data.timeKnown ? fmtTime(data.total) : `${num(data.total)} raw units`;
    const top = data.top ? data.top.name : 'None';
    return `My Orbis Wrapped (all-time): ${total} across ${num(data.rowsAll.length)} titles · ${num(data.launches)} launches · Main game: ${top} · Personality: ${data.persona.name}. Built locally from GoldHEN stats.`;
  }

  // ---------- LANDING LIVE PREVIEW ----------
  function renderLanding(snapshot) {
    const data = buildData(snapshot);
    const top = data.top;
    const top5 = data.rows.slice(0, 5);
    const collage = $('#hero-collage');
    if (collage) {
      const second = data.rows[1];
      const topArt = top ? (iconUrl(top) ? `<img src="${iconUrl(top)}" alt="${esc(top.name)}">` : `<span>${esc(initials(top.name))}</span>`) : '<span>?</span>';
      const sideArt = second ? (iconUrl(second) ? `<img src="${iconUrl(second)}" alt="${esc(second.name)}">` : `<span>${esc(initials(second.name))}</span>`) : '<span>TOP 5</span>';
      collage.innerHTML = `
        <div class="collage-card main-card">
          <div class="art-slot ${iconUrl(top) ? '' : 'fallback-art'}" ${iconUrl(top) ? '' : `style="--h:${hueFor(top ? top.title_id : 'top')}"`}>${topArt}</div>
          <div class="art-strip"><span>#1 · YOUR MAIN GAME</span><b>${top ? esc(top.name) : 'Connect to reveal'}</b></div>
        </div>
        <div class="collage-card side-card">
          <div class="side-art">${sideArt}</div>
          <span class="mini-label">${num(data.rowsAll.length)} TITLES · TOP 5</span>
        </div>
        <div class="collage-stat">
          <small>TOTAL PLAYTIME</small>
          <strong>${esc(fmtMetric(data, data.total))}</strong>
          <span>${top ? `${esc(top.name)} · ${num(data.rowsAll.length)} titles` : 'Connect to fill this in'}</span>
        </div>
        <div class="collage-sticker">YOUR YEAR<br>IN GAME FORM</div>`;
    }
    const grid = $('#preview-grid');
    if (grid) {
      const rows = top5.map((row, i) => `<div class="pv-row"><span class="r-num">0${i + 1}</span><span class="r-art">${iconUrl(row) ? `<img src="${iconUrl(row)}" alt="">` : esc(initials(row.name))}</span><span class="r-name">${esc(row.name)}</span><span class="r-time">${esc(fmtMetric(data, row.m))}</span></div>`).join('');
      const mainArt = top
        ? (iconUrl(top) ? `<div class="pv-art"><img src="${iconUrl(top)}" alt="${esc(top.name)}"></div>` : `<div class="pv-art fallback-art" style="--h:${hueFor(top.title_id)}"><span>${esc(initials(top.name))}</span></div>`)
        : '<div class="pv-empty-art">?</div>';
      grid.innerHTML = `
        <article class="pv-card pv-main">
          <div class="pv-label">01 · ${top ? 'THE GAME YOU COULDN\'T PUT DOWN' : 'YOUR MAIN GAME'}</div>
          ${mainArt}
          <div class="pv-main-foot"><strong>${top ? esc(top.name) : 'Connect to reveal'}</strong><span>${top ? `${esc(fmtMetric(data, top.m))} · ${top.starts ? `${num(top.starts)} launches` : 'no launches'} · ${pct(data.topShare)} of playtime` : 'One game. A ridiculous amount of hours.'}</span></div>
        </article>
        <article class="pv-card pv-top5">
          <div class="pv-label">02 · YOUR TOP FIVE</div>
          <div>${rows}</div>
        </article>
        <article class="pv-card pv-poster">
          <div class="pv-label">03 · THE POSTER</div>
          <canvas id="landing-poster" width="1080" height="1350" aria-label="Your Wrapped poster preview"></canvas>
          <p>Ready to post at the end.</p>
        </article>
        <article class="pv-card pv-stats">
          <div class="pv-label">TOTAL PLAYTIME · GOLDHEN LIFETIME</div>
          <div class="pv-big">${esc(fmtMetric(data, data.total))}</div>
          <div class="pv-stats-foot"><span>${num(data.rowsAll.length)} titles</span><span>${num(data.launches)} launches</span></div>
        </article>
        <article class="pv-card pv-persona">
          <div class="pv-label">YOUR GAMING PERSONALITY</div>
          <div><div class="pv-persona-name">${esc(data.persona.name)}</div><div class="pv-persona-tag">${esc(data.persona.tagline)}</div></div>
          <div class="pv-persona-chips">${data.persona.chips.slice(0, 3).map(chip => `<span>${esc(chip)}</span>`).join('')}</div>
        </article>`;
      const canvas = $('#landing-poster');
      if (canvas) renderPoster(data, canvas).catch(() => {});
    }
  }

  // ---------- COUNTERS / SLIDE NAVIGATION ----------
  function animateCount(el) {
    const target = Number(el.dataset.count) || 0;
    const duration = Number(el.dataset.dur) || 1500;
    if (reduced()) { el.textContent = num(target); return; }
    const start = performance.now();
    cancelAnimationFrame(el._raf);
    const tick = now => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 4);
      el.textContent = num(target * eased);
      if (p < 1) el._raf = requestAnimationFrame(tick);
    };
    el._raf = requestAnimationFrame(tick);
  }

  function buildProgress(count) {
    ui.progressEl.innerHTML = Array.from({ length: count }, () => '<span class="seg"><i></i></span>').join('');
  }

  function updateProgress() {
    $$('.seg', ui.progressEl).forEach((seg, i) => {
      seg.classList.remove('done', 'active');
      const bar = seg.querySelector('i');
      bar.classList.remove('go');
      if (i < state.index) seg.classList.add('done');
      if (i === state.index) { seg.classList.add('active'); void bar.offsetWidth; bar.classList.add('go'); }
    });
  }

  function goTo(index) {
    if (!state.slides.length) return;
    const nextIndex = clamp(index, 0, state.slides.length - 1);
    if (nextIndex === state.index) return;
    const oldSlide = state.slides[state.index];
    if (oldSlide) {
      oldSlide.classList.remove('is-active', 'run');
      oldSlide.classList.add('is-prev');
      $$('[data-count]', oldSlide).forEach(el => cancelAnimationFrame(el._raf));
    }
    state.index = nextIndex;
    const slide = state.slides[state.index];
    $$('.slide.is-prev', ui.slidesEl).forEach(el => { if (el !== oldSlide) el.classList.remove('is-prev'); });
    if (oldSlide && oldSlide !== state.slides[state.index - 1]) oldSlide.classList.remove('is-prev');
    slide.classList.remove('is-prev', 'run', 'is-active');
    const inner = slide.querySelector('.slide-inner');
    if (inner) inner.scrollTop = 0;
    void slide.offsetWidth;
    slide.classList.add('is-active');
    requestAnimationFrame(() => {
      slide.classList.add('run');
      $$('[data-count]', slide).forEach(el => { el.textContent = '0'; animateCount(el); });
      $$('.ring-fill', slide).forEach(ring => {
        const p = Number(ring.dataset.p) || 0;
        ring.style.transition = 'none';
        ring.style.strokeDashoffset = '100';
        requestAnimationFrame(() => {
          ring.style.transition = '';
          ring.style.strokeDashoffset = String(100 - clamp(p, 0, 100));
        });
      });
    });
    ui.curNum.textContent = pad2(state.index + 1);
    ui.totalNum.textContent = pad2(state.slides.length);
    ui.prevBtn.disabled = state.index === 0;
    ui.nextBtn.disabled = state.index === state.slides.length - 1;
    updateProgress();
    if (state.index === state.slides.length - 1) { try { ensurePoster(); } catch (_) { /* ignore */ } }
  }

  const nextSlide = () => goTo(state.index + 1);
  const prevSlide = () => goTo(state.index - 1);

  ui.prevBtn.addEventListener('click', prevSlide);
  ui.nextBtn.addEventListener('click', nextSlide);

  ui.slidesEl.addEventListener('click', async event => {
    const action = event.target.closest('[data-action="next"]');
    if (action) { event.preventDefault(); nextSlide(); return; }
    const download = event.target.closest('#download-poster');
    if (download) {
      download.disabled = true;
      try { if (!state.posterDone) await ensurePoster(); } catch (_) { /* ignore */ }
      downloadPoster();
      download.disabled = false;
      showToast('Poster saved to your downloads.');
      return;
    }
    const copy = event.target.closest('#copy-caption');
    if (copy) {
      const text = captionText(state.data);
      try { await navigator.clipboard.writeText(text); showToast('Caption copied.'); }
      catch (_) { showToast('Could not copy automatically.'); }
      return;
    }
    const replay = event.target.closest('#replay-btn');
    if (replay) { goTo(0); return; }
    if (event.target.closest('button, a, input, canvas')) return;
    if (Date.now() - (state.lastSwipe || 0) < 400) return;
    nextSlide();
  });

  ui.menuBtn.addEventListener('click', () => {
    ui.experience.classList.add('hidden');
    document.body.classList.remove('exp-open');
    ui.setup.classList.remove('hidden');
    state.posterDone = false;
    window.scrollTo(0, 0);
    refreshStatus();
  });

  document.addEventListener('keydown', event => {
    if (ui.experience.classList.contains('hidden')) return;
    if (event.target && ['INPUT', 'TEXTAREA'].includes(event.target.tagName)) return;
    const key = event.key;
    if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(key)) {
      if (key === ' ' || key === 'Enter') event.preventDefault();
      if (key === 'Enter' && event.target.closest && event.target.closest('button')) return;
      nextSlide();
    } else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(key)) {
      prevSlide();
    } else if (key === 'Home') { goTo(0); }
    else if (key === 'End') { goTo(state.slides.length - 1); }
  });

  // pointer swipe
  let pointerStart = null;
  ui.slidesEl.addEventListener('pointerdown', event => {
    if (event.target.closest('button, a, input, canvas')) return;
    pointerStart = { x: event.clientX, y: event.clientY, time: Date.now() };
  });
  ui.slidesEl.addEventListener('pointerup', event => {
    if (!pointerStart) return;
    const dx = event.clientX - pointerStart.x;
    const dy = event.clientY - pointerStart.y;
    const elapsed = Date.now() - pointerStart.time;
    pointerStart = null;
    if (elapsed > 700) return;
    if (Math.abs(dx) < 48 && Math.abs(dy) < 60) return;
    if (Math.abs(dx) > Math.abs(dy)) {
      state.lastSwipe = Date.now();
      if (dx < 0) nextSlide(); else prevSlide();
    } else if (Math.abs(dy) > 60) {
      state.lastSwipe = Date.now();
      if (dy < 0) nextSlide(); else prevSlide();
    }
  });

  // mouse wheel with simple cooldown
  let wheelLock = 0;
  ui.slidesEl.addEventListener('wheel', event => {
    const inner = event.target.closest('.slide-inner');
    if (inner && inner.scrollHeight > inner.clientHeight + 4) {
      const atTop = inner.scrollTop <= 0;
      const atBottom = inner.scrollTop + inner.clientHeight >= inner.scrollHeight - 2;
      if (!(event.deltaY > 0 && atBottom) && !(event.deltaY < 0 && atTop)) return;
    }
    const now = Date.now();
    if (now < wheelLock || Math.abs(event.deltaY) < 16) return;
    wheelLock = now + 900;
    event.preventDefault();
    if (event.deltaY > 0) nextSlide(); else prevSlide();
  }, { passive: false });

  async function openSnapshot(snapshot, quick) {
    try {
      await playGeneration(snapshot, quick);
      state.snapshot = snapshot;
      state.data = buildData(snapshot);
      state.slides = buildSlides(state.data);
      if (!state.slides.length) throw new Error('The snapshot has no usable data to show.');
      ui.slidesEl.innerHTML = '';
      state.slides.forEach(slide => ui.slidesEl.appendChild(slide));
      state.posterDone = false;
      state.index = -1;
      buildProgress(state.slides.length);
      ui.setup.classList.add('hidden');
      ui.generating.classList.add('hidden');
      ui.experience.classList.remove('hidden');
      document.body.classList.add('exp-open');
      goTo(0);
    } catch (error) {
      ui.generating.classList.add('hidden');
      ui.setup.classList.remove('hidden');
      showError(error.message || 'Could not build the Wrapped.');
    }
  }

  // ---------- INIT ----------
  loadSettings();
  updateImportSelection();
  refreshStatus();
  const heroConnect = $('#hero-connect');
  if (heroConnect) heroConnect.addEventListener('click', event => {
    event.preventDefault();
    document.querySelector('#start').scrollIntoView({ behavior: 'smooth' });
    setTimeout(() => ui.host.focus(), 420);
  });
  const heroImport = $('#hero-import');
  if (heroImport) heroImport.addEventListener('click', event => {
    event.preventDefault();
    document.querySelector('#start').scrollIntoView({ behavior: 'smooth' });
    setTimeout(() => ui.importInput.click(), 420);
  });

})();
