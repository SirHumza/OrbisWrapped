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
        ui.savedMeta.innerHTML = `${esc(totalLine)} across ${num(s.stats_count)} titles · ${esc(s.top_name || 'No top title')}<br>Unit: ${esc(unitLine)} · saved ${esc(when)}${s.has_rpc ? ' · orbisRPC sessions included' : ''}`;
        ui.savedCard.classList.remove('hidden');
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
    return `${minutes}m`;
  }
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
    const rare = launched.length ? [...launched].sort((a, b) => a.m - b.m)[0] : [...rows].sort((a, b) => a.m - b.m)[0];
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
    section.innerHTML = `<div class="slide-inner">${html}</div>`;
    return section;
  }

  function buildCover(data) {
    const rpcBadge = data.rpc ? ' + ORBISRPC' : '';
    const countLabel = `${data.rowsAll.length} titles`;
    return makeSlide('s-cover', `
      <div class="cover-orb" aria-hidden="true">
        <span class="co-ring r1"></span><span class="co-ring r2"></span><span class="co-ring r3"></span><span class="co-core"></span>
        <svg class="co-shape" style="left:16%;top:20%;color:#c8ff3d" viewBox="0 0 40 40"><path d="M20 4 L37 34 H3 Z" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linejoin="round"/></svg>
        <svg class="co-shape" style="left:8%;bottom:26%;color:#ff2e88" viewBox="0 0 40 40"><circle cx="20" cy="20" r="15" fill="none" stroke="currentColor" stroke-width="3.5"/></svg>
        <svg class="co-shape" style="right:22%;bottom:14%;color:#34d8ff" viewBox="0 0 40 40"><path d="M8 8 L32 32 M32 8 L8 32" stroke="currentColor" stroke-width="4" stroke-linecap="round"/></svg>
      </div>
      <div class="eyebrow anim" style="--d:0">ORBIS PRESENTS · ALL-TIME EDITION</div>
      <h1 class="cover-title"><span class="anim wipe" style="--d:1">ORBIS</span><span class="anim wipe" style="--d:2;display:block">WRAPPED</span></h1>
      <p class="cover-sub anim" style="--d:3">Your gaming story, wrapped.<br><span>Built from the stats your PS4 actually keeps.</span></p>
      <div class="cover-cta anim" style="--d:4">
        <button class="btn btn-primary" type="button" data-action="next">Start the story <span class="btn-arrow">→</span></button>
        <span class="cover-hint">← → keys · swipe · click</span>
      </div>
      <div class="cover-foot anim" style="--d:5">ALL-TIME STATS · GOLDHEN${rpcBadge} · NO DATES RECORDED</div>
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

  // APP_PART3
})();
