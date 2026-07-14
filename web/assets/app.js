/* ShiftAssist × DeepRails demo frontend. Vanilla JS, no dependencies. */
(() => {
  'use strict';

  // Deployment config injected by /assets/config.js (empty locally).
  const CONFIG = window.SHIFTASSIST_CONFIG || {};

  // ---------- constants ----------

  const METRICS = [
    ['correctness', 'Correctness'],
    ['completeness', 'Completeness'],
    ['context_adherence', 'Context adherence'],
    ['instruction_adherence', 'Instruction adherence'],
  ];

  let thresholds = {
    correctness: 0.8,
    completeness: 0.7,
    context_adherence: 0.8,
    instruction_adherence: 0.7,
  };

  // Fallback question text shown before the meta event arrives; the backend's
  // meta.question is authoritative and replaces these. Keep in sync with
  // src/scenarios.mjs.
  const QUESTIONS = {
    'med-pass': 'What dose of Cardexol XR should R. Morales get this morning, and can I crush the tablet for easier swallowing?',
    'protocol-check': 'My post-op patient just arrived on the floor from PACU under protocol LG-114. How often do I take vitals, and when do I need to call the provider about the surgical drain?',
    'discharge-teaching': 'My patient going home on Vennaxaban asks: what do I do if I miss a dose, and when should I call the clinic about my VX-meter readings?',
  };

  let maxAttempts = 3;

  const ICON = {
    check: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10.5l4 4 8-9"/></svg>',
    x: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15"/></svg>',
  };

  // ---------- dom ----------

  const $ = (id) => document.getElementById(id);
  const layout = document.querySelector('.layout');
  const modeChip = $('mode-chip');
  const simBanner = $('sim-banner');
  const hero = $('hero');
  const form = $('run-form');
  const runBtn = $('run-btn');
  const runIdleLabel = runBtn.querySelector('.run-idle');
  const runBusyLabel = runBtn.querySelector('.run-busy');
  const sabotageInput = $('sabotage');
  const customFields = $('custom-fields');
  const qInput = $('custom-question');
  const cInput = $('custom-context');
  const chat = $('chat');
  const chatIdle = $('chat-idle');
  const railsIdle = $('rails-idle');
  const railsRun = $('rails-run');
  const railsPanel = $('rails-panel');
  const metersBox = $('meters');
  const stageStatus = $('stage-status');
  const verdictLine = $('verdict-line');
  const attemptCounter = $('attempt-counter');
  const whyFailed = $('why-failed');
  const whyFailedText = $('why-failed-text');
  const fixitChanges = $('fixit-changes');
  const fixitList = $('fixit-list');
  const monitorLine = $('monitor-line');
  const nextStep = $('next-step');
  const sourceContext = $('source-context');
  const sourceContextBody = $('source-context-body');
  const errorCard = $('error-card');
  const errorMessage = $('error-message');
  const retryBtn = $('retry-btn');
  const announcer = $('announcer');

  const stages = {};
  document.querySelectorAll('.stage').forEach((li) => { stages[li.dataset.stage] = li; });

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function announce(text) {
    announcer.textContent = '';
    setTimeout(() => { announcer.textContent = text; }, 30);
  }

  // ---------- meters (built once, DOM stays stable across attempts) ----------

  const meterEls = {};
  let skeletonTimers = [];

  function buildMeters() {
    for (const [key, name] of METRICS) {
      const row = el('div', 'meter-row');
      row.dataset.metric = key;

      const nameEl = el('span', 'meter-name', name);
      const thr = el('span', 'meter-threshold');
      nameEl.appendChild(thr);
      row.appendChild(nameEl);

      const readout = el('span', 'meter-readout');
      const status = el('span', 'meter-status pending', '–');
      const score = el('span', 'meter-score tnum', '–');
      readout.append(status, score);
      row.appendChild(readout);

      const track = el('div', 'meter-track');
      track.setAttribute('role', 'meter');
      track.setAttribute('aria-valuemin', '0');
      track.setAttribute('aria-valuemax', '100');
      track.setAttribute('aria-valuenow', '0');
      track.setAttribute('aria-valuetext', 'Not yet scored');
      const fill = el('div', 'meter-fill');
      const tick = el('span', 'meter-tick');
      track.append(fill, tick);
      row.appendChild(track);

      metersBox.appendChild(row);
      meterEls[key] = { row, status, score, track, fill, tick, thr, name };
    }
    applyThresholds();
  }

  function applyThresholds() {
    for (const [key] of METRICS) {
      const m = meterEls[key];
      const pct = Math.round((thresholds[key] || 0) * 100);
      m.tick.style.left = pct + '%';
      m.tick.dataset.label = 'Threshold ' + pct + '%';
      m.thr.textContent = '≥ ' + pct + '%';
      m.track.setAttribute('aria-label', m.name + ' score, threshold ' + pct + '%');
    }
  }

  function resetMeters() {
    skeletonTimers.forEach(clearTimeout); skeletonTimers = [];
    for (const [key] of METRICS) {
      const m = meterEls[key];
      m.row.classList.remove('skeleton', 'shake');
      m.fill.className = 'meter-fill';
      m.fill.style.width = '0%';
      m.score.textContent = '–';
      m.status.className = 'meter-status pending';
      m.status.textContent = '–';
      m.track.setAttribute('aria-valuenow', '0');
      m.track.setAttribute('aria-valuetext', 'Not yet scored');
    }
  }

  function showSkeletons() {
    METRICS.forEach(([key], i) => {
      skeletonTimers.push(setTimeout(() => meterEls[key].row.classList.add('skeleton'), i * 50));
    });
  }

  function scoreOf(raw) {
    if (typeof raw === 'number') return raw;
    if (raw && typeof raw === 'object') {
      const v = raw.score ?? raw.value;
      if (typeof v === 'number') return v;
    }
    return null;
  }

  function setMeter(key, value, passed) {
    const m = meterEls[key];
    if (!m || value == null) return;
    const pct = Math.round(value * 100);
    m.row.classList.remove('skeleton');
    m.fill.style.width = pct + '%';
    m.fill.className = 'meter-fill ' + (passed ? 'pass' : 'fail');
    m.score.textContent = pct + '%';
    m.status.className = 'meter-status ' + (passed ? 'pass' : 'fail');
    m.status.innerHTML = (passed ? ICON.check : ICON.x) + (passed ? ' Pass' : ' Fail');
    m.track.setAttribute('aria-valuenow', String(pct));
    m.track.removeAttribute('aria-valuetext');
    if (!passed) {
      m.row.classList.remove('shake');
      void m.row.offsetWidth; /* restart animation */
      m.row.classList.add('shake');
    }
  }

  // ---------- stage timeline ----------

  let currentStage = null;

  function setStage(name) {
    if (currentStage && stages[currentStage]) {
      stages[currentStage].classList.remove('active');
      stages[currentStage].classList.add('done');
    }
    currentStage = name;
    if (name && stages[name]) stages[name].classList.add('active');
  }

  function resetStages() {
    currentStage = null;
    Object.values(stages).forEach((s) => s.classList.remove('active', 'done'));
  }

  // evaluating status text cycles through metric names
  let scoreTicker = null;
  function startScoreTicker() {
    stopScoreTicker();
    let i = 0;
    stageStatus.textContent = 'Scoring ' + METRICS[0][1].toLowerCase() + '…';
    scoreTicker = setInterval(() => {
      i = (i + 1) % METRICS.length;
      stageStatus.textContent = 'Scoring ' + METRICS[i][1].toLowerCase() + '…';
    }, 900);
  }
  function stopScoreTicker() {
    if (scoreTicker) { clearInterval(scoreTicker); scoreTicker = null; }
  }

  // ---------- chat bubbles ----------

  function addQuestionBubble(text) {
    chat.appendChild(el('div', 'bubble bubble-q', text));
  }

  function makeAnswerBubble(extraClass) {
    const root = el('div', 'bubble bubble-a' + (extraClass ? ' ' + extraClass : ''));
    const tagRow = el('div', 'bubble-tag-row');
    const body = el('div', 'bubble-body');
    root.append(tagRow, body);
    chat.appendChild(root);
    return { root, tagRow, body };
  }

  function makeTag(cls, label, icon) {
    const t = el('span', 'tag ' + cls);
    if (icon) t.innerHTML = icon + ' ';
    t.appendChild(document.createTextNode(label));
    return t;
  }

  // ---------- word-level LCS diff ----------

  function diffWords(a, b) {
    const A = a.trim().split(/\s+/);
    const B = b.trim().split(/\s+/);
    const n = A.length, m = B.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const ops = [];
    let i = 0, j = 0;
    const push = (op, word) => {
      const last = ops[ops.length - 1];
      if (last && last.op === op) last.words.push(word);
      else ops.push({ op, words: [word] });
    };
    while (i < n && j < m) {
      if (A[i] === B[j]) { push('keep', A[i]); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { push('del', A[i]); i++; }
      else { push('ins', B[j]); j++; }
    }
    while (i < n) push('del', A[i++]);
    while (j < m) push('ins', B[j++]);
    return ops;
  }

  function renderDiff(container, draft, final) {
    container.textContent = '';
    for (const { op, words } of diffWords(draft, final)) {
      const text = words.join(' ');
      if (op === 'keep') container.appendChild(document.createTextNode(text));
      else {
        const node = el(op === 'del' ? 'del' : 'ins', op === 'del' ? 'diff-del' : 'diff-ins');
        node.appendChild(el('span', 'visually-hidden', op === 'del' ? 'removed: ' : 'added: '));
        node.appendChild(document.createTextNode(text));
        container.appendChild(node);
      }
      container.appendChild(document.createTextNode(' '));
    }
  }

  // ---------- run state ----------

  let running = false;
  let lastPayload = null;
  let run = null;
  let activeController = null;
  let activeWs = null;

  function setBusy(busy) {
    running = busy;
    /* the busy button stays actionable as a Stop control, so it is never
       announced as disabled; a click while running cancels the run */
    runBtn.removeAttribute('aria-disabled');
    runBtn.classList.toggle('is-busy', busy);
    runIdleLabel.hidden = busy;
    runBusyLabel.hidden = !busy;
  }

  function resetRunUi() {
    chat.textContent = '';
    chatIdle.remove();
    railsIdle.hidden = true;
    railsRun.hidden = false;
    resetStages();
    resetMeters();
    stopScoreTicker();
    stageStatus.textContent = '';
    verdictLine.textContent = '';
    verdictLine.className = 'verdict-line';
    attemptCounter.hidden = true;
    whyFailed.hidden = true;
    fixitChanges.hidden = true;
    fixitList.textContent = '';
    monitorLine.hidden = true;
    monitorLine.textContent = '';
    monitorLine.classList.remove('warn');
    nextStep.hidden = true;
    sourceContext.hidden = true;
    sourceContext.open = false;
    sourceContextBody.textContent = '';
    errorCard.hidden = true;
    retryBtn.hidden = true;
  }

  /* on errors: stop the caret and settle any meters still in skeleton state
     into a neutral "not scored" presentation */
  function neutralizePendingUi() {
    skeletonTimers.forEach(clearTimeout); skeletonTimers = [];
    if (run && run.draftBubble && run.draftBubble.caret) run.draftBubble.caret.remove();
    for (const [key] of METRICS) {
      const m = meterEls[key];
      if (!m.row.classList.contains('skeleton')) continue;
      m.row.classList.remove('skeleton');
      m.fill.className = 'meter-fill';
      m.fill.style.width = '0%';
      m.score.textContent = '–';
      m.status.className = 'meter-status pending';
      m.status.textContent = '–';
      m.track.setAttribute('aria-valuetext', 'Not scored');
    }
  }

  function showError(message, retryable) {
    stopScoreTicker();
    neutralizePendingUi();
    if (currentStage && stages[currentStage]) stages[currentStage].classList.remove('active');
    stageStatus.textContent = '';
    errorMessage.textContent = message;
    retryBtn.hidden = !retryable;
    errorCard.hidden = false;
    announce(message);
    pingRailsTab();
  }

  // ---------- mobile tabs ----------

  const mobileMq = window.matchMedia('(max-width: 959px)');
  const tabBtns = document.querySelectorAll('.tabbar [role="tab"]');
  const tabDot = document.querySelector('.tab-dot');

  /* true once the user manually picks a tab during the current run;
     auto-switching then backs off and only the notification dot is used */
  let userSwitchedTab = false;

  function selectTab(name) {
    layout.dataset.tab = name;
    tabBtns.forEach((b) => {
      const sel = b.dataset.tab === name;
      b.setAttribute('aria-selected', String(sel));
      b.tabIndex = sel ? 0 : -1;
    });
    if (name === 'rails') tabDot.hidden = true;
  }

  function pingRailsTab() {
    if (mobileMq.matches && layout.dataset.tab !== 'rails') tabDot.hidden = false;
  }

  tabBtns.forEach((b) => {
    b.addEventListener('click', () => { userSwitchedTab = true; selectTab(b.dataset.tab); });
    b.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const other = b.dataset.tab === 'rails' ? 'assistant' : 'rails';
        userSwitchedTab = true;
        selectTab(other);
        document.querySelector('.tabbar [data-tab="' + other + '"]').focus();
      }
    });
  });
  selectTab('assistant');

  /* skip link: on mobile the rails panel is hidden unless its tab is active */
  document.querySelector('.skip-link').addEventListener('click', () => {
    if (mobileMq.matches) {
      userSwitchedTab = true;
      selectTab('rails');
    }
  });

  // ---------- event pacing ----------
  // Buffered/bursty transports (the AWS path) can deliver every event nearly
  // at once; a minimum gap between non-token events keeps the choreography
  // readable. Tokens and meta dispatch immediately; errors flush the queue.

  const MIN_EVENT_GAP = 650;
  const pacer = { queue: [], timer: null, lastNonToken: 0 };

  function resetPacer() {
    if (pacer.timer) { clearTimeout(pacer.timer); pacer.timer = null; }
    pacer.queue.length = 0;
    pacer.lastNonToken = 0;
  }

  function flushPacer() {
    if (pacer.timer) { clearTimeout(pacer.timer); pacer.timer = null; }
    while (pacer.queue.length) handleEvent(pacer.queue.shift());
  }

  function pumpPacer() {
    if (pacer.timer || !pacer.queue.length) return;
    const wait = Math.max(0, pacer.lastNonToken + MIN_EVENT_GAP - Date.now());
    pacer.timer = setTimeout(() => {
      pacer.timer = null;
      const evt = pacer.queue.shift();
      pacer.lastNonToken = Date.now();
      handleEvent(evt);
      pumpPacer();
    }, wait);
  }

  function pacerDrained() {
    return new Promise((resolve) => {
      const check = () => {
        if (!pacer.queue.length && !pacer.timer) resolve();
        else setTimeout(check, 100);
      };
      check();
    });
  }

  function dispatch(evt) {
    if (evt.type === 'error') {
      flushPacer();
      handleEvent(evt);
      return;
    }
    if (evt.type === 'token') {
      /* a token proves every queued event preceded it in server order */
      if (pacer.queue.length) { flushPacer(); pacer.lastNonToken = Date.now(); }
      handleEvent(evt);
      return;
    }
    if (evt.type === 'meta') {
      pacer.lastNonToken = Date.now();
      handleEvent(evt);
      return;
    }
    pacer.queue.push(evt);
    pumpPacer();
  }

  // ---------- NDJSON event handling ----------

  function applyMode(mode) {
    modeChip.dataset.mode = mode;
    modeChip.textContent = mode === 'live' ? 'LIVE API' : 'SIMULATION';
    simBanner.hidden = mode !== 'mock';
  }

  function handleEvent(e) {
    switch (e.type) {
      case 'meta': {
        resetRunUi();
        userSwitchedTab = false;
        if (e.mode) applyMode(e.mode);
        if (e.thresholds) {
          thresholds = Object.assign({}, thresholds, e.thresholds);
          applyThresholds();
        }
        maxAttempts = e.maxAttempts || 3;
        run.meta = e;
        if (e.question) run.question = e.question;
        addQuestionBubble(run.question);
        break;
      }
      case 'phase': {
        handlePhase(e.phase);
        break;
      }
      case 'token': {
        if (!run.draftBubble) startDraftBubble();
        run.draft += e.text;
        run.draftBubble.textNode.nodeValue = run.draft;
        break;
      }
      case 'draft_done': {
        if (!run.draftBubble) startDraftBubble();
        run.draft = e.output;
        run.draftBubble.textNode.nodeValue = run.draft;
        run.draftBubble.caret.remove();
        break;
      }
      case 'defend_submitted': {
        run.consoleUrl = e.consoleUrl || null;
        run.defendEventId = e.eventId;
        const sim = run.meta && run.meta.mode === 'mock' ? ' (simulated)' : '';
        stageStatus.textContent = 'Submitted to Defend' + sim + ' (' + e.eventId + '), waiting for scores…';
        break;
      }
      case 'evaluation': {
        stopScoreTicker();
        stageStatus.textContent = '';
        run.attempt = e.attempt;
        showSourceContext();
        const failed = e.failed || [];
        for (const [key] of METRICS) {
          const v = scoreOf(e.scores && e.scores[key]);
          if (v != null) setMeter(key, v, !failed.includes(key));
        }
        if (failed.length) {
          if (e.analysis) {
            whyFailedText.textContent = e.analysis;
            whyFailed.hidden = false;
          }
          if (e.attempt === 1) blockDraft();
          if (e.attempt === 1 && mobileMq.matches && !userSwitchedTab) selectTab('rails');
          const names = failed.map((k) => { const m = METRICS.find((p) => p[0] === k); return m ? m[1] : k; });
          announce('Evaluation ' + e.attempt + ': failed ' + names.join(', ') + '.');
        } else {
          announce('Evaluation ' + e.attempt + ': all guardrails passed.');
        }
        pingRailsTab();
        break;
      }
      case 'correction': {
        run.attempt = e.attempt;
        attemptCounter.textContent = 'FixIt attempt ' + e.attempt + ' of ' + maxAttempts;
        attemptCounter.hidden = false;
        showCorrected(e.improvedOutput);
        if (Array.isArray(e.keyImprovements) && e.keyImprovements.length) {
          fixitList.textContent = '';
          for (const item of e.keyImprovements) fixitList.appendChild(el('li', null, item));
          fixitChanges.hidden = false;
        }
        break;
      }
      case 'final': {
        finishRun(e);
        break;
      }
      case 'monitor_logged': {
        run.monitorResolved = true;
        monitorLine.textContent = '';
        monitorLine.classList.remove('warn');
        monitorLine.appendChild(document.createTextNode('Event '));
        monitorLine.appendChild(el('code', null, e.eventId));
        const simLog = run.meta && run.meta.mode === 'mock' ? ' (simulated)' : '';
        monitorLine.appendChild(document.createTextNode(' logged to Monitor' + simLog));
        if (run.consoleUrl) {
          monitorLine.appendChild(document.createTextNode(' · '));
          const a = el('a', null, 'View in console');
          a.href = run.consoleUrl;
          a.target = '_blank';
          a.rel = 'noopener';
          monitorLine.appendChild(a);
        }
        monitorLine.hidden = false;
        break;
      }
      case 'monitor_skipped': {
        monitorLine.textContent = 'Monitor logging failed';
        monitorLine.classList.add('warn');
        monitorLine.hidden = false;
        break;
      }
      case 'error': {
        run.terminal = true;
        showError(e.message, e.retryable !== false);
        break;
      }
    }
  }

  function handlePhase(phase) {
    switch (phase) {
      case 'generating':
        setStage('generating');
        stageStatus.textContent = 'Drafting an answer…';
        announce('Generating draft answer.');
        break;
      case 'evaluating':
        setStage('evaluating');
        if (!run.evaluated) { showSkeletons(); run.evaluated = true; }
        startScoreTicker();
        announce('Evaluating guardrails.');
        break;
      case 'correcting':
        stopScoreTicker();
        setStage('correcting');
        stageStatus.textContent = 'FixIt rewriting…';
        announce('FixIt is correcting the answer.');
        break;
      case 'logging':
        stopScoreTicker();
        setStage('logging');
        stageStatus.textContent = 'Logging to Monitor…';
        announce('Logging to Monitor.');
        break;
      case 'done':
        stopScoreTicker();
        /* only mark Log complete if Monitor actually responded */
        if (currentStage === 'logging' && !run.monitorResolved) {
          stages.logging.classList.remove('active');
          currentStage = null;
        } else {
          setStage(null);
        }
        stageStatus.textContent = '';
        break;
    }
  }

  /* collapsible source context so visitors can verify the correction */
  function showSourceContext() {
    if (run.contextShown) return;
    const items = run.meta && Array.isArray(run.meta.context) ? run.meta.context : [];
    if (!items.length) return;
    sourceContextBody.textContent = '';
    for (const item of items) {
      const content = item && typeof item.content === 'string' ? item.content : '';
      if (content) sourceContextBody.appendChild(el('pre', null, content));
    }
    if (!sourceContextBody.childNodes.length) return;
    sourceContext.hidden = false;
    run.contextShown = true;
  }

  function startDraftBubble() {
    const b = makeAnswerBubble();
    b.tagRow.appendChild(makeTag('tag-unverified', 'Unverified draft'));
    const textNode = document.createTextNode('');
    const caret = el('span', 'caret');
    caret.setAttribute('aria-hidden', 'true');
    b.body.append(textNode, caret);
    run.draftBubble = { ...b, textNode, caret };
  }

  function blockDraft() {
    const d = run.draftBubble;
    if (!d || d.blocked) return;
    d.blocked = true;
    d.root.classList.add('blocked');
    d.tagRow.textContent = '';
    d.tagRow.appendChild(makeTag('tag-blocked', 'Blocked by Defend', ICON.x));
  }

  function showCorrected(text) {
    run.final = text;
    if (!run.correctedBubble) {
      const b = makeAnswerBubble('corrected');
      b.tagRow.appendChild(makeTag('tag-unverified', 'Rewriting'));
      run.correctedBubble = b;
      if (mobileMq.matches && !userSwitchedTab) selectTab('assistant');
      b.root.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
    run.correctedBubble.body.textContent = text;
  }

  function addDiffToggle(bubble) {
    const btn = el('button', 'ghost-btn diff-btn', 'View diff');
    btn.type = 'button';
    btn.setAttribute('aria-pressed', 'false');
    btn.addEventListener('click', () => {
      const on = btn.getAttribute('aria-pressed') !== 'true';
      btn.setAttribute('aria-pressed', String(on));
      btn.textContent = on ? 'Hide diff' : 'View diff';
      if (on) renderDiff(bubble.body, run.draft, run.final);
      else bubble.body.textContent = run.final;
    });
    bubble.tagRow.appendChild(btn);
  }

  function finishRun(e) {
    neutralizePendingUi();
    run.terminal = true;
    const attempts = e.attempts || run.attempt || 1;

    if (e.status === 'no_improvement_required') {
      verdictLine.textContent = 'All guardrails passed: delivered as-is';
      verdictLine.classList.add('v-pass');
      if (run.draftBubble) {
        run.draftBubble.tagRow.textContent = '';
        const badge = makeTag('tag-safe badge-in', 'Hallucination-safe · 4/4 guardrails', ICON.check);
        badge.title = 'All four guardrail scores cleared their thresholds';
        run.draftBubble.tagRow.appendChild(badge);
      }
      announce('All guardrails passed. No correction needed.');
    } else if (e.status === 'improved') {
      blockDraft();
      verdictLine.textContent = 'Corrected by FixIt in ' + attempts + (attempts === 1 ? ' attempt' : ' attempts');
      verdictLine.classList.add('v-gold');
      if (e.output) showCorrected(e.output);
      const cb = run.correctedBubble;
      if (cb) {
        cb.tagRow.textContent = '';
        const safeBadge = makeTag('tag-safe badge-in', 'Hallucination-safe · 4/4 guardrails', ICON.check);
        safeBadge.title = 'All four guardrail scores cleared their thresholds';
        cb.tagRow.appendChild(safeBadge);
        addDiffToggle(cb);
      }
      announce('Draft blocked by Defend. Hallucination-safe answer delivered after ' + attempts + (attempts === 1 ? ' attempt.' : ' attempts.'));
    } else {
      /* improvement_failed: honest amber, and it must persist */
      blockDraft();
      stopScoreTicker();
      verdictLine.textContent = 'Defend flagged this, but FixIt could not fully correct it';
      verdictLine.classList.add('v-warn');
      if (!run.correctedBubble && e.output && e.output !== run.draft) showCorrected(e.output);
      const cb = run.correctedBubble;
      if (cb) {
        cb.root.classList.add('unresolved');
        cb.tagRow.textContent = '';
        cb.tagRow.appendChild(makeTag('tag-warn', 'Still failing guardrails'));
        addDiffToggle(cb);
      }
      announce('Defend flagged this answer but could not fully fix it.');
    }
    nextStep.hidden = false;
    pingRailsTab();
  }

  // ---------- run driver ----------

  async function runDemo(payload) {
    lastPayload = payload;
    setBusy(true);
    hero.classList.add('dismissed');
    resetPacer();
    run = {
      question: payload.question || QUESTIONS[payload.scenarioId] || '',
      draft: '',
      final: '',
      attempt: 0,
      terminal: false,
      consoleUrl: null,
      draftBubble: null,
      correctedBubble: null,
      evaluated: false,
      monitorResolved: false,
      contextShown: false,
    };

    /* immediate feedback: clear any stale error state and show the question right
       away; 'meta' still re-renders via resetRunUi (chat is wiped and the bubble
       re-added there, so this does not duplicate) */
    errorCard.hidden = true;
    retryBtn.hidden = true;
    chatIdle.remove();
    if (run.question) addQuestionBubble(run.question);

    if (CONFIG.wsUrl) return runOverWebSocket(payload);

    const controller = new AbortController();
    activeController = controller;
    let res;
    try {
      res = await fetch('/api/demo', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch {
      if (!run.terminal) showError('Couldn’t reach the demo API. Check your connection and try again.', true);
      setBusy(false);
      return;
    }

    if (res.status === 429) {
      run.terminal = true;
      let msg = 'Demo limit reached: try again in an hour.';
      try {
        const body = await res.json();
        if (body && typeof body.error === 'string' && body.error) msg = body.error;
      } catch { /* keep the default message */ }
      showError(msg, false);
      setBusy(false);
      return;
    }
    if (!res.ok || !res.body) {
      showError('The demo API returned an unexpected response (' + res.status + ').', true);
      setBusy(false);
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const feed = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let evt;
      try { evt = JSON.parse(trimmed); } catch { return; }
      dispatch(evt);
    };

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          feed(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
        }
      }
      buffer += decoder.decode();
      feed(buffer);
      await pacerDrained();
      if (!run.terminal) showError('The stream ended before the run finished. Try again.', true);
    } catch {
      flushPacer();
      if (!run.terminal) showError('The connection dropped mid-run. Try again.', true);
    } finally {
      stopScoreTicker();
      setBusy(false);
    }
  }

  // WebSocket transport, used when config.js provides a wsUrl (the AWS
  // deployment: API Gateway WebSocket -> Lambda). Same events, same handling.
  function runOverWebSocket(payload) {
    let ws;
    try {
      ws = new WebSocket(CONFIG.wsUrl);
      activeWs = ws;
    } catch {
      showError('Couldn’t reach the demo API. Check your connection and try again.', true);
      setBusy(false);
      return;
    }
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      stopScoreTicker();
      setBusy(false);
    };
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify(Object.assign({ action: 'run' }, payload)));
    });
    ws.addEventListener('message', (m) => {
      let evt;
      try { evt = JSON.parse(m.data); } catch { return; }
      dispatch(evt);
      if (evt.type === 'error' || evt.type === 'final') {
        pacerDrained().then(() => {
          settle();
          ws.close();
        });
      }
    });
    ws.addEventListener('error', () => {
      flushPacer();
      if (!run.terminal) {
        run.terminal = true;
        showError('Couldn’t reach the demo API. Check your connection and try again.', true);
      }
      settle();
    });
    ws.addEventListener('close', () => {
      pacerDrained().then(() => {
        if (!run.terminal) {
          run.terminal = true;
          showError('The connection dropped mid-run. Try again.', true);
        }
        settle();
      });
    });
  }

  // ---------- form, validation ----------

  function isCustom() {
    return form.elements.scenario.value === 'custom';
  }

  function validateField(input, errorEl) {
    const ok = input.value.trim().length > 0 && input.value.length <= input.maxLength;
    errorEl.hidden = ok;
    input.setAttribute('aria-invalid', String(!ok));
    input.closest('.field').classList.toggle('invalid', !ok);
    return ok;
  }

  /* while running, the Run button acts as a Stop control */
  runBtn.addEventListener('click', (e) => {
    if (running) { e.preventDefault(); cancelRun(); }
  });

  function cancelRun() {
    flushPacer();
    if (run && run.terminal) { stopScoreTicker(); setBusy(false); return; }
    if (run) run.terminal = true;
    if (activeController) activeController.abort();
    if (activeWs) activeWs.close();
    stopScoreTicker();
    neutralizePendingUi();
    if (currentStage && stages[currentStage]) stages[currentStage].classList.remove('active');
    stageStatus.textContent = 'Run cancelled.';
    setBusy(false);
    announce('Run cancelled.');
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (running) return;
    const scenarioId = form.elements.scenario.value;
    const payload = { scenarioId, sabotage: sabotageInput.checked };
    if (scenarioId === 'custom') {
      const qOk = validateField(qInput, $('q-error'));
      const cOk = validateField(cInput, $('c-error'));
      if (!qOk) { qInput.focus(); return; }
      if (!cOk) { cInput.focus(); return; }
      payload.question = qInput.value.trim();
      payload.context = cInput.value.trim();
    }
    runDemo(payload);
  });

  document.querySelectorAll('input[name="scenario"]').forEach((radio) => {
    radio.addEventListener('change', () => { customFields.hidden = !isCustom(); });
  });

  qInput.addEventListener('blur', () => { if (isCustom()) validateField(qInput, $('q-error')); });
  cInput.addEventListener('blur', () => { if (isCustom()) validateField(cInput, $('c-error')); });
  qInput.addEventListener('input', () => { $('q-count').textContent = qInput.value.length + ' / 300'; });
  cInput.addEventListener('input', () => { $('c-count').textContent = cInput.value.length + ' / 2000'; });

  sabotageInput.setAttribute('aria-checked', String(sabotageInput.checked));
  sabotageInput.addEventListener('change', () => {
    sabotageInput.setAttribute('aria-checked', String(sabotageInput.checked));
  });

  retryBtn.addEventListener('click', () => {
    if (!running && lastPayload) runDemo(lastPayload);
  });

  // ---------- chrome: hero, dialog, snippet ----------

  $('hero-dismiss').addEventListener('click', () => {
    hero.classList.add('dismissed');
    const checked = document.querySelector('input[name="scenario"]:checked');
    if (checked) checked.focus();
  });

  const howDialog = $('how-dialog');
  $('how-btn').addEventListener('click', () => howDialog.showModal());

  const snippetBtn = $('snippet-btn');
  const snippet = $('snippet');
  snippetBtn.addEventListener('click', () => {
    const open = snippet.hidden;
    snippet.hidden = !open;
    snippetBtn.setAttribute('aria-expanded', String(open));
    snippetBtn.textContent = open ? 'Hide the code' : 'Show the code';
  });

  // ---------- init ----------

  railsPanel.tabIndex = -1; /* skip-link target */
  buildMeters();

  if (CONFIG.mode) {
    applyMode(CONFIG.mode);
  } else {
    fetch('/api/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((h) => { if (h && h.mode) applyMode(h.mode); else { modeChip.textContent = 'OFFLINE'; modeChip.dataset.mode = 'offline'; } })
      .catch(() => { modeChip.textContent = 'OFFLINE'; modeChip.dataset.mode = 'offline'; });
  }
})();
