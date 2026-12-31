(() => {
  const MODES = [
    {
      key: 'compress',
      fieldClass: 'blue',
      eyebrow: 'Private • Offline • No Watermarks',
      title: 'Make it<br>smaller.',
      sub: 'Drop a video and shrink it under your exact size limit in seconds. Everything stays on your device—no uploads, no accounts, no bloat.',
      tag: 'Target MB',
      cta: 'Squeeze it ↗',
      badge: () => `Under<br>${state.targetMb} MB`
    },
    {
      key: 'trim',
      fieldClass: 'yellow',
      eyebrow: 'Exact Cuts • Zero Quality Loss',
      title: 'Keep the<br>good part.',
      sub: 'Drag the timeline handles or tap “Use playhead” for start & end, then export a clean clip in seconds.',
      tag: 'Cut clip',
      cta: 'Trim it ↗',
      badge: () => 'Exact<br>cuts'
    },
    {
      key: 'convert',
      fieldClass: 'red',
      eyebrow: 'Any Format • One Click',
      title: 'Switch it<br>instantly.',
      sub: 'Turn stubborn MOV or MKV recordings into universal MP4, looping GIF, lightweight WebM, or pure MP3 audio.',
      tag: 'Format',
      cta: 'Convert it ↗',
      badge: () => state.format.toUpperCase() + '<br>ready'
    }
  ];

  const FORMAT_NOTES = {
    mp4: 'Clean H.264 + AAC MP4 that plays everywhere (iPhone, Discord, WhatsApp, TVs).',
    gif: 'Smooth 12 fps palette-optimized looping GIF (caps at first 20s so it stays crisp).',
    webm: 'Modern VP9 + Opus WebM — super small for websites and browser embeds.',
    mp3: 'Extracts the audio track as a clean MP3 file and strips the video.'
  };

  const state = {
    modeIdx: 0,
    targetMb: 25,
    format: 'mp4',
    items: [], // { file, meta, objectUrl, status, result, outputUrl }
    activeIdx: -1,
    activeJobId: null,
    activeEventSource: null,
    activeAbort: null,
    runToken: 0,
    processing: false,
    cancelled: false
  };

  // Detect Electron desktop mode -> hide web-only marketing sections
  if (window.squeezebox?.isDesktop) {
    document.body.classList.add('is-desktop');
  }

  // DOM refs
  const hero = document.getElementById('hero');
  const heroCopy = document.getElementById('hero-copy');
  const heroEyebrow = document.getElementById('hero-eyebrow');
  const heroTitle = document.getElementById('hero-title');
  const heroSub = document.getElementById('hero-sub');
  const heroBadge = document.getElementById('hero-badge');
  const heroBadgeText = document.getElementById('hero-badge-text');
  const cardTag = document.getElementById('card-tag');
  const processBtn = document.getElementById('process-btn');
  const processBtnLabel = document.getElementById('process-btn-label');

  const dragOverlay = document.getElementById('drag-overlay');
  const dropzone = document.getElementById('dropzone');
  const fileInput = document.getElementById('file-input');
  const filePanel = document.getElementById('file-panel');
  const videoPreview = document.getElementById('video-preview');
  const fileNameEl = document.getElementById('file-name');
  const fileMetaEl = document.getElementById('file-meta');
  const clearFileBtn = document.getElementById('clear-file');
  const addMoreBtn = document.getElementById('add-more-btn');
  const queueBox = document.getElementById('queue-box');
  const queueCount = document.getElementById('queue-count');
  const queueList = document.getElementById('queue-list');
  const warningBox = document.getElementById('warning-box');

  const targetMbRange = document.getElementById('target-mb-range');
  const targetMbLabel = document.getElementById('target-mb-label');
  const compressRes = document.getElementById('compress-res');

  const trimStart = document.getElementById('trim-start');
  const trimEnd = document.getElementById('trim-end');
  const trimRangeStart = document.getElementById('trim-range-start');
  const trimRangeEnd = document.getElementById('trim-range-end');
  const trimFill = document.getElementById('trim-fill');
  const trimExact = document.getElementById('trim-exact');
  const trimSummary = document.getElementById('trim-summary');
  const setStartNow = document.getElementById('set-start-now');
  const setEndNow = document.getElementById('set-end-now');

  const convertRes = document.getElementById('convert-res');
  const convertResRow = document.getElementById('convert-res-row');
  const convertNote = document.getElementById('convert-note');

  const progressBox = document.getElementById('progress-box');
  const progressText = document.getElementById('progress-text');
  const progressPct = document.getElementById('progress-pct');
  const progressBar = document.getElementById('progress-bar');
  const progressEta = document.getElementById('progress-eta');
  const cancelBtn = document.getElementById('cancel-btn');

  const errorBox = document.getElementById('error-box');
  const resultBox = document.getElementById('result-box');
  const resBefore = document.getElementById('res-before');
  const resAfter = document.getElementById('res-after');
  const resSaved = document.getElementById('res-saved');
  const resElapsed = document.getElementById('res-elapsed');
  const resCmd = document.getElementById('res-cmd');
  const outputPreview = document.getElementById('output-preview');
  const downloadLink = document.getElementById('download-link');

  const engineStatus = document.getElementById('engine-status');
  const runtimePill = document.getElementById('runtime-pill');

  // Helpers
  function fmtBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function fmtDur(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function replayAnim(el, cls) {
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }

  function getActiveItem() {
    return state.items[state.activeIdx] || null;
  }

  function updateBadge() {
    const mode = MODES[state.modeIdx];
    heroBadgeText.innerHTML = mode.badge();
    replayAnim(heroBadge, 'pop');
  }

  function updateWarnings() {
    const item = getActiveItem();
    if (!item || !item.file) {
      warningBox.hidden = true;
      return;
    }
    const mode = MODES[state.modeIdx].key;
    const msgs = [];
    const sizeMb = item.file.size / (1024 * 1024);
    const duration = item.meta?.duration || 0;

    if (mode === 'compress') {
      if (state.targetMb >= sizeMb) {
        msgs.push(`Heads up: this video is already ${sizeMb.toFixed(1)} MB (smaller than your ${state.targetMb} MB limit).`);
      } else if (duration > 0) {
        const audioKbps = item.meta?.hasAudio ? (state.targetMb <= 8 ? 64 : state.targetMb <= 16 ? 96 : 128) : 0;
        const estKbps = (state.targetMb * 0.92 * 1024 * 1024 * 8) / duration / 1000 - audioKbps;
        if (estKbps < 180) {
          msgs.push('Very tight limit for this length — consider lowering Resolution cap to 480p or trimming first for clearer video.');
        }
      }
    } else if (mode === 'convert' && state.format === 'gif' && duration > 20) {
      msgs.push(`GIF exports are capped at the first 20s (your video is ${fmtDur(duration)}). Use Trim first to pick a specific clip.`);
    }

    if (msgs.length) {
      warningBox.textContent = msgs.join(' ');
      warningBox.hidden = false;
    } else {
      warningBox.hidden = true;
    }
  }

  function updateProcessButtonLabel() {
    const mode = MODES[state.modeIdx];
    if (state.items.length > 1) {
      const verb = mode.key === 'compress' ? 'Squeeze' : mode.key === 'trim' ? 'Trim' : 'Convert';
      processBtnLabel.textContent = `${verb} all (${state.items.length}) ↗`;
    } else {
      processBtnLabel.textContent = mode.cta;
    }
  }

  function setMode(idx) {
    const nextIdx = (idx + MODES.length) % MODES.length;
    state.modeIdx = nextIdx;
    const mode = MODES[nextIdx];

    hero.classList.remove('blue', 'yellow', 'red');
    hero.classList.add(mode.fieldClass);
    document.body.dataset.mode = mode.key;

    heroEyebrow.textContent = mode.eyebrow;
    heroTitle.innerHTML = mode.title;
    heroSub.textContent = mode.sub;
    cardTag.textContent = mode.tag;
    updateProcessButtonLabel();
    replayAnim(heroCopy, 'sb-swap');
    updateBadge();

    document.querySelectorAll('.sb-rail-thumb').forEach((btn) => {
      const active = Number(btn.dataset.state) === nextIdx;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    document.querySelectorAll('.sb-mode-panel').forEach((panel) => {
      panel.hidden = panel.dataset.panel !== mode.key;
    });

    errorBox.hidden = true;
    updateWarnings();
  }

  // Expose helper for Electron application menu accelerators
  window.__sbSetMode = setMode;

  // Rail & brand bindings
  document.querySelectorAll('.sb-rail-thumb').forEach((btn) => {
    btn.addEventListener('click', () => setMode(Number(btn.dataset.state)));
  });
  document.getElementById('rail-prev').addEventListener('click', () => setMode(state.modeIdx - 1));
  document.getElementById('rail-next').addEventListener('click', () => setMode(state.modeIdx + 1));
  document.querySelectorAll('[data-mode-jump]').forEach((el) => el.addEventListener('click', () => setMode(0)));

  // Platform Limits cards jump straight to Compress with preset MB
  document.querySelectorAll('[data-preset-mb]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setMode(0);
      setTargetMb(Number(btn.dataset.presetMb));
      hero.scrollIntoView({ behavior: 'smooth' });
    });
  });

  // Scroll-spy for top nav
  const sectionLinks = Array.from(document.querySelectorAll('[data-nav-section]'));
  function setActiveSection(id) {
    sectionLinks.forEach((a) => {
      if (a.dataset.navSection === id) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }
  const spySections = ['hero', 'limits', 'faq'].map((id) => document.getElementById(id)).filter(Boolean);
  if ('IntersectionObserver' in window && spySections.length) {
    const spy = new IntersectionObserver((entries) => {
      const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
      if (visible) setActiveSection(visible.target.id);
    }, { threshold: [0.25, 0.55] });
    spySections.forEach((s) => spy.observe(s));
  }
  sectionLinks.forEach((a) => a.addEventListener('click', () => setActiveSection(a.dataset.navSection)));

  // Theme toggle
  const themeBtn = document.getElementById('theme-toggle');
  function syncThemeBtn() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    themeBtn.setAttribute('aria-pressed', String(isDark));
    themeBtn.setAttribute('aria-label', isDark ? 'Switch to light mode' : 'Switch to dark mode');
  }
  syncThemeBtn();
  themeBtn.addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('sb-theme', next);
    syncThemeBtn();
  });

  // Mobile nav toggle
  const navToggle = document.getElementById('nav-toggle');
  const primaryNav = document.getElementById('primary-nav');
  navToggle.addEventListener('click', () => {
    const open = primaryNav.classList.toggle('open');
    navToggle.setAttribute('aria-expanded', String(open));
  });
  primaryNav.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => {
    primaryNav.classList.remove('open');
    navToggle.setAttribute('aria-expanded', 'false');
  }));

  // Runtime & engine health check
  const isStaticHost = location.hostname.endsWith('.github.io') || location.protocol === 'file:';
  runtimePill.textContent = window.squeezebox?.isDesktop ? 'Desktop App' : isStaticHost ? 'Web Showcase' : 'Private & Local';
  if (isStaticHost && !window.squeezebox?.isDesktop) {
    engineStatus.textContent = 'Get Desktop App to Process';
    engineStatus.classList.add('is-bad');
  } else {
    fetch('/api/health')
      .then((r) => r.json())
      .then((d) => {
        if (d.ok) {
          engineStatus.textContent = 'Ready to Process';
          engineStatus.classList.add('is-ok');
        } else {
          engineStatus.textContent = 'Engine Unavailable';
          engineStatus.classList.add('is-bad');
        }
      })
      .catch(() => {
        engineStatus.textContent = 'Service Offline';
        engineStatus.classList.add('is-bad');
      });
  }

  // Compress controls
  function setTargetMb(mb) {
    state.targetMb = Math.max(1, Math.min(2000, Number(mb) || 25));
    targetMbLabel.textContent = String(state.targetMb);
    targetMbRange.value = String(Math.min(150, state.targetMb));
    document.querySelectorAll('[data-mb]').forEach((chip) => {
      chip.classList.toggle('is-active', Number(chip.dataset.mb) === state.targetMb);
    });
    if (state.modeIdx === 0) updateBadge();
    updateWarnings();
  }
  document.querySelectorAll('[data-mb]').forEach((chip) => {
    chip.addEventListener('click', () => setTargetMb(Number(chip.dataset.mb)));
  });
  targetMbRange.addEventListener('input', () => setTargetMb(Number(targetMbRange.value)));

  // Trim controls + synced visual timeline slider
  function getTrimMax() {
    const item = getActiveItem();
    return Math.max(0.5, item?.meta?.duration || 10);
  }
  function syncTrimUI(seekTarget = null) {
    const max = getTrimMax();
    let s = Math.max(0, Math.min(max - 0.1, parseFloat(trimStart.value) || 0));
    let e = Math.max(s + 0.1, Math.min(max, parseFloat(trimEnd.value) || max));

    trimStart.value = s.toFixed(1);
    trimEnd.value = e.toFixed(1);
    trimRangeStart.max = String(max);
    trimRangeEnd.max = String(max);
    trimRangeStart.value = String(s);
    trimRangeEnd.value = String(e);

    const leftPct = (s / max) * 100;
    const rightPct = 100 - (e / max) * 100;
    trimFill.style.left = `${leftPct}%`;
    trimFill.style.right = `${rightPct}%`;
    trimSummary.innerHTML = `Clip length: <strong>${(e - s).toFixed(1)}s</strong> (${fmtDur(s)} → ${fmtDur(e)})`;

    if (seekTarget !== null && Number.isFinite(videoPreview.duration)) {
      videoPreview.currentTime = Math.max(0, Math.min(videoPreview.duration, seekTarget));
    }
  }
  trimStart.addEventListener('input', () => syncTrimUI(parseFloat(trimStart.value)));
  trimEnd.addEventListener('input', () => syncTrimUI(parseFloat(trimEnd.value)));
  trimRangeStart.addEventListener('input', () => {
    trimStart.value = Math.min(parseFloat(trimRangeStart.value), parseFloat(trimRangeEnd.value) - 0.1).toFixed(1);
    syncTrimUI(parseFloat(trimStart.value));
  });
  trimRangeEnd.addEventListener('input', () => {
    trimEnd.value = Math.max(parseFloat(trimRangeEnd.value), parseFloat(trimRangeStart.value) + 0.1).toFixed(1);
    syncTrimUI(parseFloat(trimEnd.value));
  });
  setStartNow.addEventListener('click', () => {
    trimStart.value = (videoPreview.currentTime || 0).toFixed(1);
    syncTrimUI();
  });
  setEndNow.addEventListener('click', () => {
    trimEnd.value = Math.max((parseFloat(trimStart.value) || 0) + 0.2, videoPreview.currentTime || 0).toFixed(1);
    syncTrimUI();
  });

  // Convert controls
  document.querySelectorAll('[data-format]').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.format = chip.dataset.format;
      document.querySelectorAll('[data-format]').forEach((c) => c.classList.toggle('is-active', c.dataset.format === state.format));
      convertNote.textContent = FORMAT_NOTES[state.format] || '';
      convertResRow.hidden = state.format === 'mp3';
      if (state.modeIdx === 2) updateBadge();
      updateWarnings();
    });
  });

  // Queue rendering & item selection
  function renderQueue() {
    if (state.items.length <= 1) {
      queueBox.hidden = true;
      return;
    }
    queueBox.hidden = false;
    queueCount.textContent = String(state.items.length);
    queueList.innerHTML = '';
    state.items.forEach((item, idx) => {
      const li = document.createElement('li');
      li.className = `sb-queue-item${idx === state.activeIdx ? ' is-active' : ''}`;
      const label = item.status === 'done' ? 'Done' : item.status === 'running' ? 'Working…' : item.status === 'error' ? 'Error' : item.status === 'cancelled' ? 'Cancelled' : 'Ready';
      const cls = item.status === 'done' ? 'done' : item.status === 'error' || item.status === 'cancelled' ? 'err' : item.status === 'running' ? 'run' : '';
      li.innerHTML = `<span class="sb-q-name">${item.file.name}</span><span class="sb-q-status ${cls}">${label}</span>`;
      li.addEventListener('click', () => selectItem(idx));
      queueList.appendChild(li);
    });
  }

  function showResult(item) {
    if (!item || !item.result || !item.outputUrl) {
      resultBox.hidden = true;
      return;
    }
    const r = item.result;
    resBefore.textContent = fmtBytes(r.originalSize);
    resAfter.textContent = fmtBytes(r.outputSize);
    const pct = r.originalSize > 0 ? Math.round(((r.originalSize - r.outputSize) / r.originalSize) * 100) : 0;
    resSaved.textContent = pct >= 0 ? `-${pct}%` : `+${Math.abs(pct)}%`;
    resSaved.style.background = pct >= 0 ? '#1e9e57' : '#0173e8';
    resElapsed.textContent = `Done in ${(r.elapsedMs / 1000).toFixed(1)}s`;
    resCmd.textContent = r.command || '';
    downloadLink.href = item.outputUrl;
    downloadLink.download = r.outputName;
    downloadLink.textContent = `Download ${r.outputName.split('.').pop().toUpperCase()} ↓`;

    // Inline output preview player before downloading
    outputPreview.innerHTML = '';
    if (r.outputMime.startsWith('video/')) {
      const v = document.createElement('video');
      v.controls = true; v.playsInline = true; v.src = item.outputUrl;
      outputPreview.appendChild(v);
    } else if (r.outputMime.startsWith('audio/')) {
      const a = document.createElement('audio');
      a.controls = true; a.src = item.outputUrl;
      outputPreview.appendChild(a);
    } else if (r.outputMime === 'image/gif') {
      const img = document.createElement('img');
      img.alt = 'Converted GIF preview'; img.src = item.outputUrl;
      outputPreview.appendChild(img);
    }

    resultBox.hidden = false;
  }

  function selectItem(idx, opts = {}) {
    const item = state.items[idx];
    if (!item) return;
    const isSameItem = state.activeIdx === idx;
    state.activeIdx = idx;
    if (!opts.preserveTrim || !isSameItem) {
      videoPreview.src = item.objectUrl;
    }
    fileNameEl.textContent = item.file.name;

    if (item.meta) {
      const d = item.meta;
      const pills = [
        fmtBytes(item.file.size),
        fmtDur(d.duration),
        d.width && d.height ? `${d.width}×${d.height}` : '',
        d.fps ? `${d.fps} fps` : '',
        d.codec ? d.codec.toUpperCase() : '',
        d.hasAudio ? 'Audio' : 'No audio'
      ].filter(Boolean);
      fileMetaEl.innerHTML = pills.map((p) => `<span>${p}</span>`).join('');
      if (!opts.preserveTrim) {
        trimStart.value = '0';
        trimEnd.value = Math.max(0.5, d.duration || 10).toFixed(1);
        syncTrimUI();
      }
    } else {
      fileMetaEl.innerHTML = `<span>${fmtBytes(item.file.size)}</span><span>Reading metadata…</span>`;
    }

    renderQueue();
    updateWarnings();
    showResult(item);
  }

  function clearAll() {
    cancelActiveJob();
    for (const item of state.items) {
      if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
      if (item.outputUrl) URL.revokeObjectURL(item.outputUrl);
    }
    state.items = [];
    state.activeIdx = -1;
    fileInput.value = '';
    videoPreview.removeAttribute('src');
    filePanel.hidden = true;
    dropzone.hidden = false;
    clearFileBtn.hidden = true;
    warningBox.hidden = true;
    resultBox.hidden = true;
    errorBox.hidden = true;
    progressBox.hidden = true;
    outputPreview.innerHTML = '';
    processBtn.disabled = true;
    updateProcessButtonLabel();
  }

  clearFileBtn.addEventListener('click', clearAll);
  addMoreBtn.addEventListener('click', () => fileInput.click());

  async function addFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => f && f.size > 0);
    if (!files.length) return;

    dropzone.hidden = true;
    filePanel.hidden = false;
    clearFileBtn.hidden = false;
    errorBox.hidden = true;
    processBtn.disabled = false;

    const firstNewIdx = state.items.length;
    for (const file of files) {
      const item = {
        file,
        meta: null,
        objectUrl: URL.createObjectURL(file),
        status: 'ready',
        result: null,
        outputUrl: null
      };
      state.items.push(item);

      // Probe asynchronously
      fetch('/api/probe', {
        method: 'POST',
        headers: { 'X-File-Name': encodeURIComponent(file.name) },
        body: file
      })
        .then((r) => r.json())
        .then((data) => {
          if (data.ok) item.meta = data;
          if (state.items[state.activeIdx] === item) selectItem(state.activeIdx);
        })
        .catch(() => {
          if (state.items[state.activeIdx] === item) {
            fileMetaEl.innerHTML = `<span>${fmtBytes(item.file.size)}</span><span>Preview ready</span>`;
          }
        });
    }

    selectItem(firstNewIdx);
    updateProcessButtonLabel();
  }

  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
  });
  fileInput.addEventListener('change', (e) => {
    addFiles(e.target.files);
    fileInput.value = '';
  });

  // Full-window drag-and-drop overlay
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    dragOverlay.hidden = false;
  });
  window.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dragOverlay.hidden = true;
  });
  window.addEventListener('drop', (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    dragDepth = 0;
    dragOverlay.hidden = true;
    addFiles(e.dataTransfer.files);
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
    if (e.key === 'Escape') {
      dragOverlay.hidden = true;
      dragDepth = 0;
      if (state.processing) cancelActiveJob();
      return;
    }
    if (typing) return;
    if (e.key === '1') setMode(0);
    else if (e.key === '2') setMode(1);
    else if (e.key === '3') setMode(2);
    else if (e.key === ' ' && !filePanel.hidden && videoPreview.src) {
      e.preventDefault();
      if (videoPreview.paused) videoPreview.play().catch(() => {});
      else videoPreview.pause();
    }
  });

  // Job cancellation (instant UI feedback + abort in-flight upload + kill server job)
  function cancelActiveJob() {
    state.cancelled = true;
    if (state.activeAbort) {
      try { state.activeAbort.abort(); } catch (_) {}
      state.activeAbort = null;
    }
    if (state.activeEventSource) {
      state.activeEventSource.close();
      state.activeEventSource = null;
    }
    if (state.activeJobId) {
      fetch(`/api/jobs/${state.activeJobId}`, { method: 'DELETE' }).catch(() => {});
      state.activeJobId = null;
    }
    progressBox.hidden = true;
    state.processing = false;
    state.runToken++;
    if (state.items.length > 0) processBtn.disabled = false;
  }
  cancelBtn.addEventListener('click', cancelActiveJob);

  async function processSingleItem(item, idx, total) {
    const mode = MODES[state.modeIdx].key;
    const params = new URLSearchParams({ mode });
    if (mode === 'compress') {
      params.set('targetMb', String(state.targetMb));
      params.set('maxHeight', compressRes.value);
    } else if (mode === 'trim') {
      params.set('start', trimStart.value || '0');
      params.set('end', trimEnd.value || '10');
      params.set('exact', trimExact.checked ? '1' : '0');
    } else if (mode === 'convert') {
      params.set('format', state.format);
      params.set('maxHeight', convertRes.value);
    }

    item.status = 'running';
    selectItem(idx, { preserveTrim: idx === state.activeIdx });
    progressBar.style.width = '2%';
    progressPct.textContent = '2%';
    progressText.textContent = total > 1 ? `[${idx + 1}/${total}] Uploading locally…` : 'Starting…';
    progressEta.textContent = 'Estimating time…';

    const abort = new AbortController();
    state.activeAbort = abort;

    const createResp = await fetch(`/api/jobs?${params.toString()}`, {
      method: 'POST',
      headers: { 'X-File-Name': encodeURIComponent(item.file.name) },
      body: item.file,
      signal: abort.signal
    });
    const created = await createResp.json();
    if (!createResp.ok || !created.ok) {
      throw new Error(created.error || 'Could not start processing job.');
    }

    // If user clicked Cancel while /api/jobs was still in-flight, cancel immediately!
    if (state.cancelled) {
      fetch(`/api/jobs/${created.jobId}`, { method: 'DELETE' }).catch(() => {});
      throw new Error('Cancelled.');
    }

    state.activeJobId = created.jobId;

    const result = await new Promise((resolve, reject) => {
      const es = new EventSource(`/api/jobs/${created.jobId}/events`);
      state.activeEventSource = es;

      es.onmessage = (ev) => {
        let data;
        try { data = JSON.parse(ev.data); } catch (_) { return; }

        if (data.status === 'running') {
          const pct = Math.max(0, Math.min(99, Number(data.percent) || 0));
          progressBar.style.width = `${pct}%`;
          progressPct.textContent = `${pct}%`;
          const prefix = total > 1 ? `[${idx + 1}/${total}] ` : '';
          progressText.textContent = `${prefix}${data.stage || 'Processing…'}`;
          const speedTxt = data.speed ? ` · ${data.speed}` : '';
          progressEta.textContent = data.etaSec !== null && data.etaSec !== undefined
            ? `About ${data.etaSec}s left${speedTxt}`
            : `Processing…${speedTxt}`;
        } else if (data.status === 'done') {
          es.close();
          state.activeEventSource = null;
          progressBar.style.width = '100%';
          progressPct.textContent = '100%';
          resolve(data.result);
        } else if (data.status === 'cancelled') {
          es.close();
          state.activeEventSource = null;
          reject(new Error('Cancelled.'));
        } else if (data.status === 'error') {
          es.close();
          state.activeEventSource = null;
          reject(new Error(data.error || 'Processing failed.'));
        }
      };

      es.onerror = () => {
        es.close();
        state.activeEventSource = null;
        reject(new Error(state.cancelled ? 'Cancelled.' : 'Lost connection to processing engine.'));
      };
    });

    if (state.cancelled) throw new Error('Cancelled.');

    const dlResp = await fetch(result.downloadUrl, { signal: abort.signal });
    if (!dlResp.ok) throw new Error('Failed to retrieve output file.');
    const blob = await dlResp.blob();
    if (item.outputUrl) URL.revokeObjectURL(item.outputUrl);
    item.outputUrl = URL.createObjectURL(blob);
    item.result = result;
    item.status = 'done';
    state.activeJobId = null;
    state.activeAbort = null;
    showResult(item);
    renderQueue();
  }

  // Run single or sequential batch queue
  processBtn.addEventListener('click', async () => {
    if (!state.items.length || state.processing) return;
    const myToken = ++state.runToken;
    state.processing = true;
    state.cancelled = false;
    processBtn.disabled = true;
    errorBox.hidden = true;
    resultBox.hidden = true;
    progressBox.hidden = false;

    const total = state.items.length;
    try {
      for (let i = 0; i < total; i++) {
        if (state.cancelled || state.runToken !== myToken) break;
        const item = state.items[i];
        try {
          await processSingleItem(item, i, total);
        } catch (err) {
          if (state.runToken === myToken) {
            item.status = state.cancelled ? 'cancelled' : 'error';
            renderQueue();
            if (!state.cancelled) {
              errorBox.textContent = `${item.file.name}: ${err.message}`;
              errorBox.hidden = false;
            }
          }
          break;
        }
      }
    } finally {
      if (state.runToken === myToken) {
        state.processing = false;
        state.activeJobId = null;
        processBtn.disabled = state.items.length === 0;
        progressBox.hidden = true;
      }
    }
  });

  // Scroll reveal
  const reveals = document.querySelectorAll('.sb-reveal');
  if (!('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    reveals.forEach((el) => el.classList.add('in'));
  } else {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (en.isIntersecting) {
          en.target.classList.add('in');
          io.unobserve(en.target);
        }
      });
    }, { threshold: 0.08 });
    reveals.forEach((el) => io.observe(el));
  }
})();
