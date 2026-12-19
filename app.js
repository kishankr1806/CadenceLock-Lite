(() => {
  'use strict';

  const PROFILE_KEY = 'cadencelock_profile_v1';
  const HISTORY_KEY = 'cadencelock_history_v1';
  const REQUIRED_SAMPLES = 3;
  const MIN_LENGTH = 4;
  const MAX_HISTORY = 5;

  const $ = (id) => document.getElementById(id);

  const state = {
    scoringMode: 'strict',
    tolerancePct: 25,
    profile: null,
    draftPassphrase: '',
    enrollSamples: [],
    buffers: { enroll: [], verify: [] },
    lastAttempt: null,
    history: [],
  };

  /**
   * Computes inter-key intervals (ms) from raw performance.now() timestamps.
   * @param {number[]} timestamps
   * @returns {number[]}
   */
  function getIntervals(timestamps) {
    const deltas = [];
    for (let i = 1; i < timestamps.length; i++) {
      deltas.push(timestamps[i] - timestamps[i - 1]);
    }
    return deltas;
  }

  /**
   * Returns the arithmetic mean of a numeric array.
   * @param {number[]} nums
   * @returns {number}
   */
  function mean(nums) {
    return nums.length ? nums.reduce((sum, n) => sum + n, 0) / nums.length : 0;
  }

  /**
   * Averages 3 enrollment interval arrays element-by-element.
   * @param {number[][]} samples
   * @returns {number[]}
   */
  function averageProfile(samples) {
    return samples[0].map((_, i) => {
      const avg = mean(samples.map((s) => s[i]));
      return Number(avg.toFixed(2));
    });
  }

  /**
   * Scores an attempt against an enrolled rhythm profile.
   * @param {number[]} expected
   * @param {number[]} actual
   * @param {number} tolerancePct Allowed deviation percentage (5 to 50).
   * @param {'strict' | 'normalized'} [mode='strict']
   * @returns {{ score: number, requiredScore: number, passed: boolean, beats: Array<object> }}
   */
  function scoreAttempt(expected, actual, tolerancePct, mode = 'strict') {
    const count = Math.min(expected.length, actual.length);
    const requiredScore = 100 - tolerancePct;
    const tolRatio = tolerancePct / 100;
    const expMean = mean(expected.slice(0, count));
    const actMean = mean(actual.slice(0, count));

    const beats = [];
    let total = 0;

    for (let i = 0; i < count; i++) {
      const exp = expected[i];
      const act = actual[i];

      let errorRatio;
      if (mode === 'normalized') {
        const normExp = exp / Math.max(expMean, 1);
        const normAct = act / Math.max(actMean, 1);
        errorRatio = Math.abs(normAct - normExp) / Math.max(normExp, 0.01);
      } else {
        errorRatio = Math.abs(act - exp) / Math.max(exp, 1);
      }

      const intervalScore = Math.max(0, 1 - errorRatio) * 100;
      total += intervalScore;

      const status =
        errorRatio <= tolRatio ? 'match' : errorRatio <= tolRatio * 1.5 ? 'warn' : 'mismatch';

      beats.push({ expectedMs: exp, actualMs: act, status });
    }

    const score = count ? Number((total / count).toFixed(1)) : 0;
    return { score, requiredScore, passed: score >= requiredScore, beats };
  }

  /**
   * Checks whether a keydown event inserts a single printable character.
   * Ignores modifier keys (Shift, Ctrl, Alt, Meta) and navigation keys.
   * @param {KeyboardEvent} e
   * @returns {boolean}
   */
  function isPrintableKey(e) {
    return e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
  }

  /**
   * Captures keystroke timestamps while staying synced across Backspace,
   * held-key repeats, and modifier keys like Shift.
   * @param {KeyboardEvent} e
   * @param {'enroll' | 'verify'} target
   */
  function handleKeyDown(e, target) {
    if (e.repeat) return;

    const input = $(`${target}-input`);
    const buf = state.buffers[target];
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;

    if (e.key === 'Backspace') {
      if (end > start) buf.splice(start, end - start);
      else if (start > 0) buf.splice(start - 1, 1);
      return;
    }

    if (e.key === 'Delete') {
      if (end > start) buf.splice(start, end - start);
      else if (start < buf.length) buf.splice(start, 1);
      return;
    }

    if (!isPrintableKey(e)) return;

    const now = performance.now();
    if (end > start) buf.splice(start, end - start, now);
    else buf.splice(start, 0, now);
  }

  /**
   * Reconciles the timestamp buffer after each input event (handles bulk deletes
   * or unexpected inserts) and updates the live cadence bars.
   * @param {'enroll' | 'verify'} target
   */
  function syncBuffer(target) {
    const input = $(`${target}-input`);
    const buf = state.buffers[target];
    const len = input.value.length;

    if (len === 0) {
      buf.length = 0;
    } else if (buf.length > len) {
      buf.length = len;
    } else if (buf.length < len) {
      input.value = '';
      buf.length = 0;
      warnInput(target, 'Uncaptured text cleared. Please type manually.');
    }

    renderLiveBars(target);
  }

  /**
   * Blocks paste and drag-drop into passphrase inputs.
   * @param {Event} e
   * @param {'enroll' | 'verify'} target
   */
  function blockPaste(e, target) {
    e.preventDefault();
    warnInput(target, 'Paste is disabled. Type manually to record timing.');
  }

  /**
   * Flashes a shake animation and warning message on the target input.
   * @param {'enroll' | 'verify'} target
   * @param {string} msg
   */
  function warnInput(target, msg) {
    const input = $(`${target}-input`);
    input.classList.remove('shake');
    void input.offsetWidth;
    input.classList.add('shake');

    if (target === 'enroll') {
      setFeedback(msg, 'warn');
    } else {
      document.documentElement.dataset.state = 'warning';
      $('verdict-title').textContent = 'Input blocked';
      $('verdict-detail').textContent = msg;
    }
  }

  /**
   * Handles 3-step enrollment and persists the averaged profile in localStorage.
   * @param {SubmitEvent} e
   */
  function handleEnroll(e) {
    e.preventDefault();
    const input = $('enroll-input');
    const text = input.value;
    const timestamps = state.buffers.enroll.slice();

    if (text.length < MIN_LENGTH) {
      setFeedback(`Enter at least ${MIN_LENGTH} characters.`, 'error');
      return;
    }
    if (timestamps.length !== text.length) {
      input.value = '';
      state.buffers.enroll.length = 0;
      setFeedback('Timing out of sync. Please re-type.', 'error');
      return;
    }

    if (state.enrollSamples.length === 0) {
      state.draftPassphrase = text;
    } else if (text !== state.draftPassphrase) {
      input.value = '';
      state.buffers.enroll.length = 0;
      setFeedback(`Must match "${state.draftPassphrase}".`, 'error');
      return;
    }

    const intervals = getIntervals(timestamps);
    state.enrollSamples.push(intervals);
    input.value = '';
    state.buffers.enroll.length = 0;

    if (state.enrollSamples.length < REQUIRED_SAMPLES) {
      const left = REQUIRED_SAMPLES - state.enrollSamples.length;
      setFeedback(`Sample ${state.enrollSamples.length}/3 saved. Type ${left} more time${left > 1 ? 's' : ''}.`, 'success');
      updateEnrollUI();
      renderBars(state.draftPassphrase, intervals, []);
      input.focus();
      return;
    }

    state.profile = {
      passphrase: state.draftPassphrase,
      intervals: averageProfile(state.enrollSamples),
    };
    localStorage.setItem(PROFILE_KEY, JSON.stringify(state.profile));

    state.enrollSamples = [];
    state.draftPassphrase = '';
    state.lastAttempt = null;
    document.documentElement.dataset.state = 'unlocked';
    setFeedback(`Profile saved (${Math.round(mean(state.profile.intervals))}ms avg gap). Switch to Unlock.`, 'success');
    updateProfileUI();
    updateEnrollUI(true);
    renderBars(state.profile.passphrase, state.profile.intervals, []);
  }

  /**
   * Verifies a submitted passphrase attempt and updates verdict, bars, and history.
   * @param {SubmitEvent} e
   */
  function handleVerify(e) {
    e.preventDefault();
    const input = $('verify-input');
    const text = input.value;

    if (!state.profile) {
      document.documentElement.dataset.state = 'warning';
      $('verdict-title').textContent = 'No profile';
      $('verdict-detail').textContent = 'Enroll a passphrase first.';
      return;
    }
    if (!text) return;

    const actual = getIntervals(state.buffers.verify);
    input.value = '';
    state.buffers.verify.length = 0;

    if (text !== state.profile.passphrase) {
      state.lastAttempt = null;
      renderVerdict({ score: 0, requiredScore: 100 - state.tolerancePct, passed: false, wrongText: true });
      addHistory(0, false, 'Wrong text');
      return;
    }

    const res = scoreAttempt(state.profile.intervals, actual, state.tolerancePct, state.scoringMode);
    state.lastAttempt = actual;
    renderVerdict(res);
    renderBars(state.profile.passphrase, state.profile.intervals, actual, res.beats);
    addHistory(res.score, res.passed, state.scoringMode);
  }

  /**
   * Re-evaluates the latest attempt when tolerance or scoring mode changes.
   */
  function reScoreLast() {
    if (!state.profile || !state.lastAttempt) return;
    const res = scoreAttempt(state.profile.intervals, state.lastAttempt, state.tolerancePct, state.scoringMode);
    renderVerdict(res);
    renderBars(state.profile.passphrase, state.profile.intervals, state.lastAttempt, res.beats);
  }

  /**
   * Renders the unlock/denied verdict card and progress bar.
   * @param {{ score: number, requiredScore: number, passed: boolean, wrongText?: boolean }} res
   */
  function renderVerdict(res) {
    document.documentElement.dataset.state = res.passed ? 'unlocked' : 'denied';
    $('verify-result').dataset.verdict = res.passed ? 'unlocked' : 'denied';
    $('verdict-title').textContent = res.passed ? 'Unlocked' : 'Access Denied';
    $('verdict-detail').textContent = res.wrongText
      ? 'Passphrase text did not match.'
      : `Required ≥ ${res.requiredScore}% (${state.scoringMode === 'strict' ? 'Strict ms' : 'Normalized'})`;
    $('verdict-score').textContent = `${res.score.toFixed(1)}%`;
    $('score-fill').style.width = `${Math.min(100, res.score)}%`;
    $('score-threshold').style.left = `${res.requiredScore}%`;
  }

  /**
   * Updates cadence bars while typing in either enroll or verify mode.
   * @param {'enroll' | 'verify'} target
   */
  function renderLiveBars(target) {
    const text = $(`${target}-input`).value;
    const live = getIntervals(state.buffers[target]);

    if (target === 'verify' && state.profile) {
      const preview = live.length
        ? scoreAttempt(state.profile.intervals, live, state.tolerancePct, state.scoringMode).beats
        : [];
      renderBars(state.profile.passphrase, state.profile.intervals, live, preview);
      return;
    }
    renderBars(text, [], live);
  }

  /**
   * Renders expected vs. actual interval comparison bars.
   * @param {string} text
   * @param {number[]} expected
   * @param {number[]} actual
   * @param {Array<{ status: string }>} [beats=[]]
   */
  function renderBars(text, expected, actual, beats = []) {
    const container = $('cadence-bars');
    const count = Math.max(expected.length, actual.length);
    if (!count) {
      container.innerHTML = '<p class="empty">Start typing to see keystroke intervals.</p>';
      return;
    }

    const maxMs = Math.max(250, ...expected, ...actual);
    const label = (ch) => (ch === ' ' ? '␣' : ch || '·');
    container.innerHTML = '';

    for (let i = 0; i < count; i++) {
      const exp = expected[i];
      const act = actual[i];
      const status = beats[i]?.status || 'live';

      const row = document.createElement('div');
      row.className = 'beat-row';
      row.innerHTML = `
        <span class="beat-pair">${label(text[i])} → ${label(text[i + 1])}</span>
        <div class="beat-tracks">
          ${exp !== undefined ? `<div class="track"><div class="fill expected" style="width:${(exp / maxMs) * 100}%"></div></div>` : ''}
          ${act !== undefined ? `<div class="track"><div class="fill ${status}" style="width:${(act / maxMs) * 100}%"></div></div>` : ''}
        </div>
        <span class="beat-ms">${act !== undefined ? `${Math.round(act)}ms` : '—'}${exp !== undefined ? ` / ${Math.round(exp)}ms` : ''}</span>
      `;
      container.appendChild(row);
    }
  }

  /**
   * Stores an attempt in the 5-item history log and persists it.
   * @param {number} score
   * @param {boolean} passed
   * @param {string} note
   */
  function addHistory(score, passed, note) {
    state.history.unshift({
      score,
      passed,
      note,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    });
    state.history = state.history.slice(0, MAX_HISTORY);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(state.history));
    renderHistory();
  }

  /**
   * Renders the last 5 unlock attempts.
   */
  function renderHistory() {
    const list = $('history-list');
    if (!state.history.length) {
      list.innerHTML = '<li class="empty">No attempts yet.</li>';
      return;
    }
    list.innerHTML = state.history
      .map(
        (h) => `
        <li class="history-item ${h.passed ? 'passed' : ''}">
          <div class="history-meta">
            <strong>${h.passed ? 'Unlocked' : 'Denied'}</strong>
            <span class="muted">${h.note} · ${h.time}</span>
          </div>
          <span class="history-score">${h.score.toFixed(1)}%</span>
        </li>`
      )
      .join('');
  }

  function setFeedback(msg, tone = '') {
    const el = $('enroll-feedback');
    el.textContent = msg;
    el.dataset.tone = tone;
  }

  function updateProfileUI() {
    const pill = $('profile-status');
    pill.classList.toggle('enrolled', Boolean(state.profile));
    pill.textContent = state.profile ? `Enrolled (${state.profile.passphrase.length} chars)` : 'Not enrolled';
  }

  function updateEnrollUI(allDone = false) {
    for (let i = 0; i < REQUIRED_SAMPLES; i++) {
      const el = $(`step-${i + 1}`);
      el.classList.toggle('done', allDone || i < state.enrollSamples.length);
      el.classList.toggle('active', !allDone && i === state.enrollSamples.length);
    }
  }

  function switchTab(mode) {
    const isEnroll = mode === 'enroll';
    $('tab-enroll').classList.toggle('active', isEnroll);
    $('tab-enroll').setAttribute('aria-selected', String(isEnroll));
    $('panel-enroll').hidden = !isEnroll;

    $('tab-verify').classList.toggle('active', !isEnroll);
    $('tab-verify').setAttribute('aria-selected', String(!isEnroll));
    $('panel-verify').hidden = isEnroll;

    if (!isEnroll && state.profile && !state.lastAttempt) {
      renderBars(state.profile.passphrase, state.profile.intervals, []);
    }
    $(`${mode}-input`).focus();
  }

  function init() {
    try {
      state.profile = JSON.parse(localStorage.getItem(PROFILE_KEY));
      state.history = JSON.parse(localStorage.getItem(HISTORY_KEY)) || [];
    } catch {
      state.profile = null;
      state.history = [];
    }

    ['enroll', 'verify'].forEach((target) => {
      const input = $(`${target}-input`);
      input.addEventListener('keydown', (e) => handleKeyDown(e, target));
      input.addEventListener('input', () => syncBuffer(target));
      input.addEventListener('paste', (e) => blockPaste(e, target));
      input.addEventListener('drop', (e) => blockPaste(e, target));
    });

    $('enroll-form').addEventListener('submit', handleEnroll);
    $('verify-form').addEventListener('submit', handleVerify);
    $('tab-enroll').addEventListener('click', () => switchTab('enroll'));
    $('tab-verify').addEventListener('click', () => switchTab('verify'));

    $('reset-btn').addEventListener('click', () => {
      localStorage.removeItem(PROFILE_KEY);
      state.profile = null;
      state.enrollSamples = [];
      state.draftPassphrase = '';
      state.lastAttempt = null;
      $('enroll-input').value = '';
      $('verify-input').value = '';
      state.buffers.enroll.length = 0;
      state.buffers.verify.length = 0;
      document.documentElement.dataset.state = 'idle';
      setFeedback('Profile cleared.', 'warn');
      updateProfileUI();
      updateEnrollUI();
      renderBars('', [], []);
    });

    $('tolerance-slider').addEventListener('input', (e) => {
      state.tolerancePct = Number(e.target.value);
      const minScore = 100 - state.tolerancePct;
      $('tolerance-value').textContent = `±${state.tolerancePct}% · Min ${minScore}%`;
      $('score-threshold').style.left = `${minScore}%`;
      reScoreLast();
    });

    const setScoringMode = (mode) => {
      state.scoringMode = mode;
      $('mode-strict').classList.toggle('active', mode === 'strict');
      $('mode-strict').setAttribute('aria-pressed', String(mode === 'strict'));
      $('mode-normalized').classList.toggle('active', mode === 'normalized');
      $('mode-normalized').setAttribute('aria-pressed', String(mode === 'normalized'));
      reScoreLast();
    };
    $('mode-strict').addEventListener('click', () => setScoringMode('strict'));
    $('mode-normalized').addEventListener('click', () => setScoringMode('normalized'));

    $('clear-history-btn').addEventListener('click', () => {
      state.history = [];
      localStorage.removeItem(HISTORY_KEY);
      renderHistory();
    });

    updateProfileUI();
    updateEnrollUI(Boolean(state.profile));
    renderHistory();
    if (state.profile) switchTab('verify');
  }

  init();
})();
