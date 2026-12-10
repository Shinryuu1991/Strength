const DEFAULT_PROGRAMME = [
  {day:'Monday',label:'Push',exercises:[
    {name:'Bench Press',target:'3x5',type:'compound',sets:3},
    {name:'Shoulder Press',target:'3x8',type:'compound',sets:3},
    {name:'Incline Chest Flys',target:'3x12',type:'isolation',sets:3},
    {name:'Skull Crushers',target:'3x10',type:'isolation',sets:3},
  ]},
  {day:'Tuesday',label:'Pull',exercises:[
    {name:'Pull-ups',target:'3x5',type:'compound',sets:3},
    {name:'T-Bar Rows',target:'3x8',type:'compound',sets:3},
    {name:'EZ Bar Curls',target:'3x10',type:'isolation',sets:3},
    {name:'Rear Delt Raises',target:'3x15',type:'isolation',sets:3},
  ]},
  {day:'Thursday',label:'Legs + Core',exercises:[
    {name:'Front Squats',target:'3x5',type:'compound',sets:3},
    {name:'Romanian Deadlifts',target:'3x8',type:'compound',sets:3},
    {name:'Calf Raises',target:'3x20',type:'isolation',sets:3},
    {name:'Plank',target:'3x45s',type:'isolation',sets:3},
    {name:'Dead Bug',target:'3x10/side',type:'isolation',sets:3},
  ]},
  {day:'Friday',label:'Accessory',exercises:[
    {name:'Kettlebell Swings',target:'3x15',type:'compound',sets:3},
    {name:'Lateral Raises',target:'3x15',type:'isolation',sets:3},
    {name:'Hammer Curls',target:'3x12',type:'isolation',sets:3},
    {name:'Single-Leg RDL',target:'3x12/side',type:'isolation',sets:3},
    {name:'Farmers Carries',target:'3x~20m',type:'isolation',sets:3},
  ]},
];

const ALL_DAYS = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];

let state = {
  cycle: 1, week: 1,
  currentDay: null,
  logData: {},
  currentLift: 'Bench Press',
  currentView: 'log',
  programme: null,
  openEditDay: null,
  renamingDay: null,
  prevView: 'log',
  openNotes: {},
  bodyweight: [],      // [{date:'YYYY-MM-DD', kg:Number, waist:Number|null}]
  sessionDates: {},    // sessionKey -> 'YYYY-MM-DD' of first entry
  sessionTimes: {},    // sessionKey -> {start, end, mins} for the burn estimate
  manualKg: null,      // body weight used for burn when the Body tab is empty
  steps: [],           // [{date:'YYYY-MM-DD', steps:Number}] daily totals from the phone
  heightCm: 197,       // for stride length in the walking estimate
};

/* ── PERSISTENCE ── */
function loadState() {
  try {
    const s = localStorage.getItem('ironlog_v2');
    if (s) Object.assign(state, JSON.parse(s));
  } catch(e) {}
  if (!state.programme) state.programme = JSON.parse(JSON.stringify(DEFAULT_PROGRAMME));
  const today = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][new Date().getDay()];
  if (!state.currentDay) {
    const trainingDays = state.programme.map(d => d.day);
    state.currentDay = trainingDays.includes(today) ? today : trainingDays[0];
  }
}

function saveState() {
  clearTimeout(saveTimer);
  try { localStorage.setItem('ironlog_v2', JSON.stringify(state)); } catch(e) {}
}

// Autosave: inputs call this so nothing is lost if the app is closed mid-session.
let saveTimer = null;
function queueSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveState, 400);
}
// Flush any pending save when the app is backgrounded or closed.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveState(); });
window.addEventListener('pagehide', saveState);

/* ── HELPERS ── */
function getWeekKey() { return `C${state.cycle}W${state.week}`; }
function getSessionKey(day) { return `${day}_${getWeekKey()}`; }

/* ── INIT ── */
function init() {
  loadState();
  buildDayTabs();
  renderLogView();
  updateCycleButtons();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

/* ── DAY TABS ── */
function buildDayTabs() {
  const c = document.getElementById('dayTabs');
  c.innerHTML = '';
  state.programme.forEach(d => {
    const btn = document.createElement('button');
    btn.className = 'day-tab' + (d.day === state.currentDay ? ' active' : '');
    btn.textContent = d.day.substring(0, 3).toUpperCase();
    btn.onclick = () => { state.currentDay = d.day; buildDayTabs(); renderLogView(); };
    c.appendChild(btn);
  });
}

/* ── LOG VIEW ── */
// Minimum reps for a set to pass, read from the first number after the "x":
// "3x5" → 5, "3x10-12" → 10, "3x8/side" → 8, "3x5 wave" → 5, "3xRIR2" → null (no check).
function parseRepTarget(target) {
  const m = String(target || '').match(/x\s*(\d+)/i);
  return m ? parseInt(m[1], 10) : null;
}

function maxKg(exSets) {
  let best = null;
  (exSets || []).forEach(s => {
    if (s && s.kg !== undefined && s.kg !== '') { const v = parseFloat(s.kg); if (!isNaN(v) && (best === null || v > best)) best = v; }
  });
  return best;
}

// Status badge for one exercise: fail, then PR, then pass. A PR means beating the best
// from every *other* session, so matching your old best doesn't re-award it.
function statusBadgeHtml(ex, exSets, sessionKey) {
  const repTarget = parseRepTarget(ex.target);
  const top = maxKg(exSets);
  const prev = computePRs(sessionKey)[ex.name];
  const isPR = top !== null && top > 0 && (prev === undefined || top > prev);
  const logged = s => s && s.reps !== undefined && s.reps !== '';
  const anyLogged = exSets.some(logged);
  const anyFail = repTarget !== null && exSets.some(s => logged(s) && parseInt(s.reps, 10) < repTarget);
  if (anyFail) return '<div class="fail-badge">fail</div>';   // missed reps outrank a heavier weight
  if (isPR && anyLogged) return '<div class="pr-star">★ PR</div>';
  if (anyLogged) return '<div class="pass-badge">pass</div>';
  return '';
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function getExerciseData(key, exName) {
  return (state.logData[key] && state.logData[key][exName]) || [];
}

function renderLogView() {
  const dayObj = state.programme.find(d => d.day === state.currentDay);
  const isDeload = state.week === 4;
  const banner = document.getElementById('deloadBanner');
  if (!dayObj) {
    document.getElementById('sessionDay').textContent = (state.currentDay || '') + ' — Rest';
    document.getElementById('sessionSubtitle').textContent = '';
    document.getElementById('exerciseArea').innerHTML = '<div class="rest-day-msg">Rest day<span>Nothing to log today.</span></div>';
    banner.style.display = 'none';
    return;
  }
  document.getElementById('sessionDay').textContent = dayObj.day + ' — ' + dayObj.label;
  const loggedOn = state.sessionDates && state.sessionDates[getSessionKey(dayObj.day)];
  document.getElementById('sessionSubtitle').textContent = (loggedOn ? getWeekKey() + ' · logged ' + fmtDate(loggedOn) + ' — ' : '') + dayObj.exercises.map(e => e.name).join(' · ');
  banner.style.display = isDeload ? 'block' : 'none';

  const key = getSessionKey(dayObj.day);
  const saved = state.logData[key] || {};
  let html = '';
  let lastType = null;
  const lbl = (txt, extra) => '<div class="set-label"' + (extra || '') + '>' + txt + '</div>';

  dayObj.exercises.forEach((ex, ei) => {
    if (ex.type !== lastType) {
      html += '<div class="section-label" style="padding-top:' + (lastType ? '.75rem' : '0') + '">' + (ex.type === 'compound' ? 'Compound' : 'Isolation / Core') + '</div>';
      lastType = ex.type;
    }
    const setsToShow = setsFor(ex);
    const exSets = saved[ex.name] || [];
    const feelVal = (exSets.find(s => s && s.feel) || {}).feel || '';
    const repTarget = parseRepTarget(ex.target);
    const savedNote = (saved['__notes__'] && saved['__notes__'][ex.name]) || '';
    const noteOpen = state.openNotes && state.openNotes[key + '_' + ei];

    // "All sets" kg shows a value only when every shown set has the same weight.
    const shownKgs = [];
    for (let s = 0; s < setsToShow; s++) shownKgs.push((exSets[s] && exSets[s].kg) || '');
    const allKg = shownKgs.every(v => v === shownKgs[0]) ? shownKgs[0] : '';

    // Grid: row 1 labels, row 2 kg, row 3 reps. First column = "all sets" weight.
    let grid = lbl('all sets');
    for (let s = 0; s < setsToShow; s++) grid += lbl('S' + (s + 1), ' id="setlbl-' + ei + '-' + s + '"');
    grid += '<input class="set-input kg-all" type="number" inputmode="decimal" min="0" step="0.5" placeholder="kg" value="' + escapeHtml(allKg) + '" data-ex="' + ei + '" oninput="handleKgAll(this)">';
    for (let s = 0; s < setsToShow; s++) {
      grid += '<input class="set-input kg-set" type="number" inputmode="decimal" min="0" step="0.5" placeholder="kg" value="' + escapeHtml(shownKgs[s]) + '" data-ex="' + ei + '" data-set="' + s + '" oninput="handleSetKg(this)">';
    }
    grid += lbl('reps', ' style="align-self:center"');
    for (let s = 0; s < setsToShow; s++) {
      const repVal = (exSets[s] && exSets[s].reps) || '';
      const setFailed = repTarget !== null && repVal !== '' && parseInt(repVal, 10) < repTarget;
      grid += '<input class="set-input' + (setFailed ? ' set-fail' : '') + '" type="number" inputmode="numeric" min="0" step="1" placeholder="—" value="' + escapeHtml(repVal) + '" data-ex="' + ei + '" data-set="' + s + '" oninput="handleRepInput(this)">';
    }

    html += '<div class="exercise-card ' + ex.type + '" id="excard-' + ei + '">'
      + '<div class="exercise-name-row">'
        + '<div class="exercise-name">' + escapeHtml(ex.name) + '</div>'
        + '<div style="display:flex;align-items:center;gap:6px">'
          + '<select class="feel-select-ex" data-ex="' + ei + '" onchange="handleFeelEx(this)">'
            + '<option value="">feel —</option>'
            + ['E — Easy','M — Moderate','H — Hard','F — Failed'].map(o => '<option value="' + o[0] + '"' + (feelVal === o[0] ? ' selected' : '') + '>' + o + '</option>').join('')
          + '</select>'
        + '</div>'
      + '</div>'
      + '<div style="display:flex;align-items:center;gap:8px;padding:0 14px 6px;min-height:24px">'
        + '<div class="target-badge">' + escapeHtml(ex.target) + '</div>'
        + '<div id="statusbadge-' + ei + '">' + statusBadgeHtml(ex, exSets, key) + '</div>'
      + '</div>'
      + '<div class="set-grid" style="grid-template-columns:1.2fr ' + Array(setsToShow).fill('1fr').join(' ') + '">' + grid + '</div>'
      + '<div style="padding:0 14px 14px">'
        + '<button class="notes-btn' + (savedNote ? ' notes-btn-active' : '') + '" onclick="toggleNote(' + ei + ')">'
          + (savedNote ? '✎ Edit note' : '+ Add note')
        + '</button>'
        + (noteOpen ? '<textarea class="note-input" data-ex="' + ei + '" placeholder="How did this go? Form cues, observations…" oninput="handleNote(this)">' + escapeHtml(savedNote) + '</textarea>' : '')
      + '</div>'
    + '</div>';
  });
  html += '<div id="burnCard">' + burnCardHtml(key) + '</div>';
  document.getElementById('exerciseArea').innerHTML = html;
}

function setsFor(ex) { return state.week === 4 ? Math.min(2, ex.sets) : ex.sets; }

// Returns {dayObj, key, ex, ei, sets} for an input element, creating storage as needed.
function ctxFor(el) {
  const dayObj = state.programme.find(d => d.day === state.currentDay);
  if (!dayObj) return null;
  const key = getSessionKey(dayObj.day);
  const ei = parseInt(el.dataset.ex, 10);
  const ex = dayObj.exercises[ei];
  if (!ex) return null;
  if (!state.logData[key]) state.logData[key] = {};
  if (!Array.isArray(state.logData[key][ex.name])) state.logData[key][ex.name] = [];
  stampSession(key);
  return { key, ex, ei, sets: state.logData[key][ex.name] };
}

function setAt(sets, s) { if (!sets[s]) sets[s] = {}; return sets[s]; }

function refreshBadge(c) {
  const slot = document.getElementById('statusbadge-' + c.ei);
  if (slot) slot.innerHTML = statusBadgeHtml(c.ex, c.sets, c.key);
  refreshBurn();
}

// Weight for every set at once (straight sets). Per-set boxes update to match.
function handleKgAll(el) {
  const c = ctxFor(el); if (!c) return;
  const n = setsFor(c.ex);
  for (let s = 0; s < n; s++) setAt(c.sets, s).kg = el.value;
  document.querySelectorAll('.kg-set[data-ex="' + c.ei + '"]').forEach(inp => { inp.value = el.value; });
  refreshBadge(c); queueSave();
}

// Weight for one set (wave loading, ramping, back-off sets).
function handleSetKg(el) {
  const c = ctxFor(el); if (!c) return;
  setAt(c.sets, parseInt(el.dataset.set, 10)).kg = el.value;
  const vals = Array.from(document.querySelectorAll('.kg-set[data-ex="' + c.ei + '"]')).map(i => i.value);
  const all = document.querySelector('.kg-all[data-ex="' + c.ei + '"]');
  if (all) all.value = vals.every(v => v === vals[0]) ? vals[0] : '';
  refreshBadge(c); queueSave();
}

function handleRepInput(el) {
  const c = ctxFor(el); if (!c) return;
  const s = parseInt(el.dataset.set, 10);
  setAt(c.sets, s).reps = el.value;
  const repTarget = parseRepTarget(c.ex.target);
  const setFailed = repTarget !== null && el.value !== '' && parseInt(el.value, 10) < repTarget;
  el.classList.toggle('set-fail', setFailed);
  const label = document.getElementById('setlbl-' + c.ei + '-' + s);
  if (label) label.classList.toggle('set-label-fail', setFailed);
  refreshBadge(c); queueSave();
}

function handleFeelEx(el) {
  const c = ctxFor(el); if (!c) return;
  const n = setsFor(c.ex);
  for (let s = 0; s < n; s++) setAt(c.sets, s).feel = el.value;
  queueSave();
  refreshBurn();
}

function toggleNote(ei) {
  const noteKey = getSessionKey(state.currentDay) + '_' + ei;
  if (!state.openNotes) state.openNotes = {};
  state.openNotes[noteKey] = !state.openNotes[noteKey];
  renderLogView();
}

function handleNote(el) {
  const dayObj = state.programme.find(d => d.day === state.currentDay);
  if (!dayObj) return;
  const key = getSessionKey(dayObj.day);
  const ex = dayObj.exercises[parseInt(el.dataset.ex, 10)];
  if (!ex) return;
  if (!state.logData[key]) state.logData[key] = {};
  if (!state.logData[key]['__notes__']) state.logData[key]['__notes__'] = {};
  state.logData[key]['__notes__'][ex.name] = el.value;
  stampSession(key);
  queueSave();
}

function saveSession() {
  const key = getSessionKey(state.currentDay);
  const t = state.sessionTimes && state.sessionTimes[key];
  if (t && !t.end) t.end = Date.now();   // freeze the auto timer at the first Log Session tap
  saveState();
  refreshBurn();
  const b = burnFor(key);
  showToast('Session saved — ' + getWeekKey() + (b.kcal ? ' · ≈' + b.kcal + ' kcal' : ''));
}

/* ── SESSION BURN ESTIMATE ──
   kcal ≈ MET × body weight (kg) × hours. Weight × reps alone is a few kcal of mechanical work;
   nearly all the burn is time under effort, so duration, body weight and effort drive this.
   MET values from the Compendium of Physical Activities (resistance training):
   light 3.5, moderate 5.0, vigorous 6.0. */
const FEEL_MET = { E: 3.5, M: 5.0, H: 6.0, F: 6.0 };

function burnFor(key) {
  const t = (state.sessionTimes && state.sessionTimes[key]) || {};
  const autoMins = t.start ? Math.round(((t.end || Date.now()) - t.start) / 60000) : 0;
  const manual = t.mins > 0;
  const mins = manual ? t.mins : Math.min(autoMins, 180);
  const bw = state.bodyweight && state.bodyweight.length ? state.bodyweight[state.bodyweight.length - 1].kg : state.manualKg;
  const feels = [];
  const session = state.logData[key] || {};
  Object.entries(session).forEach(([n, sets]) => {
    if (n === '__notes__' || !Array.isArray(sets)) return;
    const f = (sets.find(x => x && x.feel) || {}).feel;
    if (FEEL_MET[f]) feels.push(FEEL_MET[f]);
  });
  const met = feels.length ? feels.reduce((a, b) => a + b, 0) / feels.length : 5.0;
  const usable = bw > 0 && mins >= 10;
  const kcal = usable ? Math.round(met * bw * mins / 60 / 5) * 5 : 0;
  return { mins, autoMins, manual, running: !!t.start && !t.end && !manual, bw, met, rated: feels.length, kcal };
}

function burnCardHtml(key) {
  const b = burnFor(key);
  const effort = b.met >= 5.75 ? 'Hard' : b.met >= 4.25 ? 'Moderate' : 'Easy';
  let big, sub;
  if (!b.bw) { big = '—'; sub = 'Add your weight below, or log a weigh-in on the Body tab.'; }
  else if (b.mins < 10) { big = '—'; sub = b.running ? 'Timer is running. The estimate appears after 10 minutes.' : 'Enter how long the session took.'; }
  else { big = '≈' + b.kcal; sub = 'kcal · range ' + Math.round(b.kcal * 0.8 / 10) * 10 + '–' + Math.round(b.kcal * 1.2 / 10) * 10; }
  return '<div class="burn-card">'
    + '<div class="burn-top"><div><div class="stat-label">Session burn · estimate</div><div class="burn-val">' + big + '</div><div class="stat-sub">' + sub + '</div></div></div>'
    + '<div class="burn-fields">'
      + '<label class="burn-field"><span>Minutes</span><input type="number" inputmode="numeric" min="0" max="300" value="' + (b.mins || '') + '" placeholder="—" onchange="setBurnMins(this.value)"><em>' + (b.manual ? 'set by you' : b.running ? 'timing…' : 'auto') + '</em></label>'
      + '<label class="burn-field"><span>Body kg</span>' + (state.bodyweight && state.bodyweight.length
          ? '<div class="burn-static">' + b.bw.toFixed(1) + '</div><em>from Body tab</em>'
          : '<input type="number" inputmode="decimal" step="0.1" value="' + (state.manualKg || '') + '" placeholder="—" onchange="setManualKg(this.value)"><em>until you weigh in</em>') + '</label>'
      + '<div class="burn-field"><span>Effort</span><div class="burn-static">' + effort + '</div><em>' + (b.rated ? 'from ' + b.rated + ' feel rating' + (b.rated > 1 ? 's' : '') : 'rate feel to refine') + '</em></div>'
    + '</div>'
    + '<div class="burn-note">Already built into your 2,500 kcal target. Track it, don\'t eat it back.</div>'
  + '</div>';
}

function refreshBurn() {
  const el = document.getElementById('burnCard');
  if (!el || !state.currentDay) return;
  const active = document.activeElement;
  if (active && el.contains(active)) return;   // don't redraw under the user's thumb
  el.innerHTML = burnCardHtml(getSessionKey(state.currentDay));
}

function setBurnMins(v) {
  const key = getSessionKey(state.currentDay);
  if (!state.sessionTimes) state.sessionTimes = {};
  const t = state.sessionTimes[key] || (state.sessionTimes[key] = {});
  const n = parseInt(v, 10);
  if (n > 0) t.mins = Math.min(n, 300); else delete t.mins;
  stampSession(key);
  saveState();
  document.activeElement && document.activeElement.blur();
  refreshBurn();
}

function setManualKg(v) {
  const n = parseFloat(v);
  state.manualKg = n > 20 && n < 400 ? Math.round(n * 10) / 10 : null;
  saveState();
  document.activeElement && document.activeElement.blur();
  refreshBurn();
}

// Keep the running timer's estimate fresh while the log is on screen.
setInterval(() => { if (state.currentView === 'log' && !document.hidden) refreshBurn(); }, 30000);

/* ── PR COMPUTATION ── */
// Iterates logged sets, skipping the notes entry (an object, not a list of sets).
function forEachLoggedSet(fn, excludeKey) {
  Object.entries(state.logData).forEach(([key, session]) => {
    if (key === excludeKey || !session) return;
    Object.entries(session).forEach(([exName, sets]) => {
      if (exName === '__notes__' || !Array.isArray(sets)) return;
      sets.forEach(s => fn(key, exName, s));
    });
  });
}

function computePRs(excludeKey) {
  const prs = {};
  forEachLoggedSet((key, exName, s) => {
    if (s && s.kg !== undefined && s.kg !== '') {
      const v = parseFloat(s.kg);
      if (!isNaN(v) && (prs[exName] === undefined || v > prs[exName])) prs[exName] = v;
    }
  }, excludeKey);
  return prs;
}

function findPRWeek(lift, prKg) {
  for (const [key, session] of Object.entries(state.logData)) {
    if (Array.isArray(session[lift])) {
      for (const s of session[lift]) {
        if (s && parseFloat(s.kg) === prKg) {
          const wk = key.split('_')[1] || key;
          const d = state.sessionDates && state.sessionDates[key];
          return d ? wk + ' · ' + fmtDate(d) : wk;
        }
      }
    }
  }
  return '—';
}

/* ── PROGRESS VIEW ── */
function renderProgressView() {
  const prs = computePRs();
  // Count sessions with at least one logged rep, not every session that was merely opened.
  const sessionsLogged = Object.values(state.logData).filter(sess => sess && Object.entries(sess).some(([n, sets]) =>
    n !== '__notes__' && Array.isArray(sets) && sets.some(x => x && x.reps !== undefined && x.reps !== ''))).length;
  const totalPRs = Object.keys(prs).length;
  const bestBench = prs['Bench Press'] || '—';
  const weekLabel = ['Build', 'Overload', 'Push', 'Deload'][state.week - 1];

  document.getElementById('statsGrid').innerHTML = `
    <div class="stat-card"><div class="stat-label">Position</div><div class="stat-val">C${state.cycle} W${state.week}</div><div class="stat-sub">${weekLabel} phase</div></div>
    <div class="stat-card"><div class="stat-label">Sessions</div><div class="stat-val">${sessionsLogged}</div><div class="stat-sub">logged total</div></div>
    <div class="stat-card"><div class="stat-label">Bench PR</div><div class="stat-val stat-pr">${bestBench}${typeof bestBench === 'number' ? 'kg' : ''}</div><div class="stat-sub">personal record</div></div>
    <div class="stat-card"><div class="stat-label">Lifts tracked</div><div class="stat-val">${totalPRs}</div><div class="stat-sub">with data</div></div>`;

  const allLifts = [];
  state.programme.forEach(d => d.exercises.forEach(ex => { if (!allLifts.includes(ex.name)) allLifts.push(ex.name); }));

  const liftSel = document.getElementById('liftSelector');
  liftSel.innerHTML = '';
  allLifts.forEach(l => {
    const btn = document.createElement('button');
    btn.className = 'lift-btn' + (l === state.currentLift ? ' active' : '');
    btn.textContent = l;
    btn.onclick = () => { state.currentLift = l; renderProgressView(); };
    liftSel.appendChild(btn);
  });

  buildProgressChart();
  buildPRList(prs);
}

// Chart colours follow the Iron theme.
const CHART = { accent: '#E8A33D', fill: 'rgba(232,163,61,0.10)', muted: 'rgba(237,234,228,0.35)', grid: 'rgba(255,255,255,0.06)', text: '#8A857C', font: 'Barlow Condensed' };
if (typeof Chart !== 'undefined') {
  Chart.defaults.color = CHART.text;
  Chart.defaults.font.family = CHART.font;
  Chart.defaults.font.size = 13;
}

let chartInst = null;
function buildProgressChart() {
  const lift = state.currentLift;
  const labels = [], data = [];
  for (let c = 1; c <= state.cycle; c++) {
    for (let w = 1; w <= 4; w++) {
      if (c === state.cycle && w > state.week) break;
      const label = `C${c}W${w}`;
      labels.push(label);
      let best = null;
      Object.entries(state.logData).forEach(([key, session]) => {
        if (key.endsWith('_' + label)) {
          if (Array.isArray(session[lift])) session[lift].forEach(s => {
            if (s && s.kg) { const v = parseFloat(s.kg); if (best === null || v > best) best = v; }
          });
        }
      });
      data.push(best);
    }
  }
  const canvas = document.getElementById('progressChart');
  if (chartInst) { chartInst.destroy(); chartInst = null; }
  chartInst = new Chart(canvas, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label: lift, data,
        borderColor: CHART.accent,
        backgroundColor: CHART.fill,
        pointBackgroundColor: data.map(function(v){return v ? CHART.accent : 'transparent';}),
        pointRadius: data.map(function(v){return v ? 5 : 0;}), tension: .3, fill: true, spanGaps: true,
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: ctx => ctx.parsed.y !== null ? ctx.parsed.y + 'kg' : 'No data' } }
      },
      scales: {
        x: { ticks: { font: { family: CHART.font, size: 13 }, maxRotation: 0, autoSkip: true }, grid: { display: false } },
        y: { ticks: { font: { family: CHART.font, size: 13 }, callback: v => v + 'kg' }, grid: { color: CHART.grid } }
      }
    }
  });
}

function buildPRList(prs) {
  const el = document.getElementById('prList');
  if (!Object.keys(prs).length) {
    el.innerHTML = '<div style="padding:1rem 0;font-size:13px;color:var(--text2)">No PRs yet — start logging sessions.</div>';
    return;
  }
  el.innerHTML = Object.entries(prs).map(([lift, kg]) => {
    const wk = findPRWeek(lift, kg);
    return `<div class="pr-row"><div><div class="pr-lift">${lift}</div><div class="pr-week">${wk}</div></div><div class="pr-val">${kg}kg</div></div>`;
  }).join('');
}

/* ── VIEW SWITCHING ── */
function switchView(v) {
  state.currentView = v;
  document.querySelectorAll('.view').forEach(el => el.classList.remove('active'));
  document.getElementById('view-' + v).classList.add('active');
  document.querySelectorAll('#mainViewToggle .vt-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === v);
  });
  if (v === 'progress') renderProgressView();
  if (v === 'body') renderBodyView();
  document.getElementById('mainViewToggle').style.display = '';
  document.getElementById('editToggleBtn').textContent = 'Edit plan';
}

function toggleEditView() {
  if (state.currentView === 'edit') { closeEditView(); return; }
  state.prevView = state.currentView;
  state.currentView = 'edit';
  document.querySelectorAll('.view').forEach(el => el.classList.remove('active'));
  document.getElementById('view-edit').classList.add('active');
  document.getElementById('mainViewToggle').style.display = 'none';
  document.getElementById('editToggleBtn').textContent = 'Done editing';
  renderEditView();
}

function closeEditView() {
  state.currentView = state.prevView || 'log';
  document.querySelectorAll('.view').forEach(el => el.classList.remove('active'));
  document.getElementById('view-' + state.currentView).classList.add('active');
  document.getElementById('mainViewToggle').style.display = '';
  document.getElementById('editToggleBtn').textContent = 'Edit plan';
  saveState();
  buildDayTabs();
  renderLogView();
  if (state.currentView === 'progress') renderProgressView();
  if (state.currentView === 'body') renderBodyView();
}

/* ── EDIT VIEW ── */
function renderEditView() {
  renderPresetOptions();
  renderBackupNote();
  const container = document.getElementById('editDayList');
  container.innerHTML = '';
  state.programme.forEach((dayObj, di) => {
    const isOpen = state.openEditDay === di;
    const isRenaming = state.renamingDay === di;
    const card = document.createElement('div');
    card.className = 'edit-day-card';
    card.innerHTML = `
      <div class="edit-day-header" onclick="toggleEditDay(${di})">
        <div>
          <div class="edit-day-name">${dayObj.day} — ${dayObj.label}</div>
          <div class="edit-day-meta">${dayObj.exercises.length} exercise${dayObj.exercises.length !== 1 ? 's' : ''}</div>
        </div>
        <div class="edit-day-chevron${isOpen ? ' open' : ''}">▼</div>
      </div>
      <div class="edit-day-body${isOpen ? ' open' : ''}">
        ${isRenaming ? `
          <div class="rename-modal">
            <div class="rename-modal-label">Day name</div>
            <input id="renameDay_${di}" value="${dayObj.day}" placeholder="e.g. Monday">
            <div class="rename-modal-label">Session label</div>
            <input id="renameLabel_${di}" value="${dayObj.label}" placeholder="e.g. Push">
            <div class="rename-actions">
              <button class="rename-confirm" onclick="confirmRenameDay(${di})">Save</button>
              <button class="rename-cancel" onclick="cancelRename()">Cancel</button>
            </div>
          </div>` : ''}
        <div class="edit-col-labels">
          <div class="ecl" style="flex:1">Exercise</div>
          <div class="ecl" style="width:72px;text-align:center">Target</div>
          <div class="ecl" style="width:58px;text-align:center">Type</div>
          <div class="ecl" style="width:42px;text-align:center">Sets</div>
          <div style="width:24px"></div>
        </div>
        ${dayObj.exercises.map((ex, ei) => `
          <div class="edit-ex-row">
            <div class="ex-drag">⠿</div>
            <input class="ex-name-input" value="${ex.name}" placeholder="Exercise name" oninput="updateExField(${di},${ei},'name',this.value)">
            <input class="ex-target-input" value="${ex.target}" placeholder="3x5" oninput="updateExField(${di},${ei},'target',this.value)">
            <select class="ex-type-select" onchange="updateExField(${di},${ei},'type',this.value)">
              <option value="compound" ${ex.type === 'compound' ? 'selected' : ''}>Cmpd</option>
              <option value="isolation" ${ex.type === 'isolation' ? 'selected' : ''}>Isol</option>
            </select>
            <input class="ex-sets-input" type="number" inputmode="numeric" min="1" max="10" value="${ex.sets}" oninput="updateExField(${di},${ei},'sets',parseInt(this.value)||3)">
            <button class="ex-del-btn" onclick="deleteExercise(${di},${ei})">×</button>
          </div>`).join('')}
        <button class="add-ex-btn" onclick="addExercise(${di})">+ add exercise</button>
        <div class="edit-day-actions">
          <button class="rename-day-btn" onclick="startRenameDay(${di})">Rename day</button>
          <button class="del-day-btn" onclick="deleteDay(${di})">Remove day</button>
        </div>
      </div>`;
    container.appendChild(card);
  });
}

function toggleEditDay(di) {
  state.openEditDay = state.openEditDay === di ? null : di;
  state.renamingDay = null;
  renderEditView();
}

function updateExField(di, ei, field, val) {
  state.programme[di].exercises[ei][field] = val;
}

function deleteExercise(di, ei) {
  if (state.programme[di].exercises.length <= 1) { showToast('Need at least one exercise'); return; }
  state.programme[di].exercises.splice(ei, 1);
  renderEditView();
}

function addExercise(di) {
  state.programme[di].exercises.push({ name: 'New Exercise', target: '3x10', type: 'isolation', sets: 3 });
  renderEditView();
  setTimeout(() => {
    const inputs = document.querySelectorAll('.ex-name-input');
    const last = inputs[inputs.length - 1];
    if (last) { last.focus(); last.select(); }
  }, 50);
}

function startRenameDay(di) {
  state.renamingDay = di;
  state.openEditDay = di;
  renderEditView();
  setTimeout(() => { const el = document.getElementById('renameDay_' + di); if (el) { el.focus(); el.select(); } }, 50);
}

function cancelRename() { state.renamingDay = null; renderEditView(); }

function confirmRenameDay(di) {
  const newDay = document.getElementById('renameDay_' + di).value.trim();
  const newLabel = document.getElementById('renameLabel_' + di).value.trim();
  if (!newDay) return;
  const old = state.programme[di].day;
  state.programme[di].day = newDay;
  state.programme[di].label = newLabel || newDay;
  if (state.currentDay === old) state.currentDay = newDay;
  const newLogData = {};
  Object.entries(state.logData).forEach(([key, val]) => {
    newLogData[key.startsWith(old + '_') ? key.replace(old + '_', newDay + '_') : key] = val;
  });
  state.logData = newLogData;
  state.renamingDay = null;
  renderEditView();
  showToast('Day renamed');
}

function deleteDay(di) {
  if (state.programme.length <= 1) { showToast('Need at least one training day'); return; }
  const removed = state.programme.splice(di, 1)[0];
  if (state.currentDay === removed.day) state.currentDay = state.programme[0].day;
  state.openEditDay = null;
  renderEditView();
  showToast(removed.day + ' removed');
}

function addDay() {
  const usedDays = state.programme.map(d => d.day);
  const nextDay = ALL_DAYS.find(d => !usedDays.includes(d)) || 'New Day';
  state.programme.push({ day: nextDay, label: 'Session', exercises: [{ name: 'Exercise 1', target: '3x10', type: 'compound', sets: 3 }] });
  state.openEditDay = state.programme.length - 1;
  state.renamingDay = state.programme.length - 1;
  renderEditView();
  setTimeout(() => { const el = document.getElementById('renameDay_' + (state.programme.length - 1)); if (el) { el.focus(); el.select(); } }, 50);
}

/* ── IMPORT / EXPORT ── */
const PRESETS = {
  'Cut — Dec 2026 (home, 3-day full body)': [
    {day:'Monday',label:'Bench',exercises:[
      {name:'Bench Press',target:'3x5 wave',type:'compound',sets:3},
      {name:'Back Squat',target:'3x5',type:'compound',sets:3},
      {name:'Chest-Supported DB Row',target:'3x10-12',type:'compound',sets:3},
      {name:'Incline DB Curl',target:'3x10-12',type:'isolation',sets:3},
      {name:'Band Face Pull',target:'3x15',type:'isolation',sets:3},
    ]},
    {day:'Wednesday',label:'Pull',exercises:[
      {name:'Deadlift',target:'3x5',type:'compound',sets:3},
      {name:'Landmine Press',target:'3x8/side',type:'compound',sets:3},
      {name:'Pull-ups',target:'3xRIR2',type:'compound',sets:3},
      {name:'DB Overhead Extension',target:'3x10-12',type:'isolation',sets:3},
      {name:'Kettlebell Swings',target:'5x15',type:'compound',sets:5},
    ]},
    {day:'Friday',label:'Volume',exercises:[
      {name:'Close-Grip Bench',target:'3x6-8',type:'compound',sets:3},
      {name:'Back Squat (Light)',target:'3x8',type:'compound',sets:3},
      {name:'Chest-Supported DB Row',target:'3x10-12',type:'compound',sets:3},
      {name:'Incline DB Curl',target:'3x10-12',type:'isolation',sets:3},
      {name:'Band Face Pull',target:'3x15',type:'isolation',sets:3},
    ]},
  ],
  'Iron Log default (4-day split)': DEFAULT_PROGRAMME,
};

function renderPresetOptions() {
  const sel = document.getElementById('presetSelect');
  if (!sel || sel.options.length) return;
  Object.keys(PRESETS).forEach(name => {
    const o = document.createElement('option');
    o.value = name; o.textContent = name;
    sel.appendChild(o);
  });
}

// Returns a cleaned programme, or throws an Error with a readable message.
function validateProgramme(p) {
  if (!Array.isArray(p) || !p.length) throw new Error('Expected a list of training days');
  const seen = new Set();
  return p.map((d, di) => {
    if (!d || typeof d.day !== 'string' || !d.day.trim()) throw new Error('Day ' + (di + 1) + ' has no "day" name');
    const day = d.day.trim();
    if (seen.has(day)) throw new Error('"' + day + '" appears twice');
    seen.add(day);
    if (!Array.isArray(d.exercises) || !d.exercises.length) throw new Error(day + ' has no exercises');
    return {
      day,
      label: (typeof d.label === 'string' && d.label.trim()) || day,
      exercises: d.exercises.map((ex, ei) => {
        if (!ex || typeof ex.name !== 'string' || !ex.name.trim()) throw new Error(day + ': exercise ' + (ei + 1) + ' has no name');
        const sets = parseInt(ex.sets, 10);
        return {
          name: ex.name.trim(),
          target: (ex.target != null ? String(ex.target) : '3x10'),
          type: ex.type === 'isolation' ? 'isolation' : 'compound',
          sets: sets >= 1 && sets <= 10 ? sets : 3,
        };
      }),
    };
  });
}

function applyProgramme(p, sourceName) {
  const clean = validateProgramme(JSON.parse(JSON.stringify(p)));
  if (!confirmReplace(clean, sourceName)) return;
  state.programme = clean;
  const today = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][new Date().getDay()];
  const days = clean.map(d => d.day);
  state.currentDay = days.includes(today) ? today : days[0];
  state.openEditDay = null;
  state.renamingDay = null;
  saveState();
  renderEditView();
  buildDayTabs();
  showToast('Loaded ' + clean.length + '-day plan');
}

function confirmReplace(clean, sourceName) {
  const summary = clean.map(d => d.day + ' — ' + d.label + ' (' + d.exercises.length + ')').join('\n');
  return window.confirm('Replace your current plan with ' + sourceName + '?\n\n' + summary + '\n\nLogged sets are kept.');
}

function loadPreset() {
  const name = document.getElementById('presetSelect').value;
  if (!PRESETS[name]) return;
  try { applyProgramme(PRESETS[name], '"' + name + '"'); }
  catch (e) { showToast(e.message); }
}

function importFromText() {
  const raw = document.getElementById('importText').value.trim();
  if (!raw) { showToast('Paste some JSON first'); return; }
  let parsed;
  try { parsed = JSON.parse(raw); } catch (e) { showToast('Not valid JSON'); return; }
  // Accept either a bare programme array or {programme:[...]}
  if (parsed && !Array.isArray(parsed) && Array.isArray(parsed.programme)) parsed = parsed.programme;
  try {
    applyProgramme(parsed, 'the pasted plan');
    document.getElementById('importText').value = '';
  } catch (e) { showToast(e.message); }
}

function exportProgramme() {
  const json = JSON.stringify(state.programme, null, 2);
  const done = () => showToast('Plan copied');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(json).then(done, () => fallbackCopy(json, done));
  } else fallbackCopy(json, done);
}

function fallbackCopy(text, done) {
  const ta = document.getElementById('importText');
  ta.value = text;
  ta.focus(); ta.select();
  try { document.execCommand('copy'); done(); } catch (e) { showToast('Select the text and copy it'); }
}

/* ── DATES ── */
// Local calendar dates as 'YYYY-MM-DD' (not UTC, so a 6am weigh-in lands on the right day).
function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function dayNum(str) { const [y, m, d] = str.split('-').map(Number); return Date.UTC(y, m - 1, d) / 86400000; }
function strFromDayNum(n) { return new Date(n * 86400000).toISOString().slice(0, 10); }
function fmtDate(str) {
  const [y, m, d] = str.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
}
function stampSession(key) {
  if (!state.sessionDates) state.sessionDates = {};
  if (!state.sessionDates[key]) state.sessionDates[key] = todayStr();
  if (!state.sessionTimes) state.sessionTimes = {};
  if (!state.sessionTimes[key]) state.sessionTimes[key] = { start: Date.now() };
}

/* ── BODY WEIGHT ── */
function validBodyEntry(e) {
  return e && /^\d{4}-\d{2}-\d{2}$/.test(e.date) && typeof e.kg === 'number' && e.kg > 0;
}

function saveBodyEntry() {
  const date = document.getElementById('bwDate').value || todayStr();
  const kg = parseFloat(document.getElementById('bwKg').value);
  const waistRaw = parseFloat(document.getElementById('bwWaist').value);
  if (!(kg > 20 && kg < 400)) { showToast('Enter a weight in kg'); return; }
  const existing = (state.bodyweight || []).find(e => e.date === date);
  // A blank waist box keeps whatever waist was already logged for that day.
  const waist = waistRaw > 0 ? Math.round(waistRaw * 10) / 10 : (existing && existing.waist) || null;
  const entry = { date, kg: Math.round(kg * 10) / 10, waist };
  const list = (state.bodyweight || []).filter(e => e.date !== date);
  list.push(entry);
  list.sort((a, b) => a.date.localeCompare(b.date));
  state.bodyweight = list;
  saveState();
  document.getElementById('bwKg').value = '';
  document.getElementById('bwWaist').value = '';
  renderBodyView();
  showToast('Weigh-in saved — ' + fmtDate(date));
}

function deleteBodyEntry(date) {
  if (!window.confirm('Delete the weigh-in for ' + fmtDate(date) + '?')) return;
  state.bodyweight = (state.bodyweight || []).filter(e => e.date !== date);
  saveState();
  renderBodyView();
}

// Mean weight of entries in the 7 days ending on `endDay` (a day number). Null if fewer than 3 entries.
function weekAvg(entries, endDay) {
  const inWin = entries.filter(e => { const n = dayNum(e.date); return n <= endDay && n > endDay - 7; });
  if (inWin.length < 3) return null;
  return inWin.reduce((a, e) => a + e.kg, 0) / inWin.length;
}

function bodyStats() {
  const list = state.bodyweight || [];
  if (!list.length) return null;
  const latest = list[list.length - 1];
  const end = dayNum(latest.date);
  const avg = weekAvg(list, end);
  const prevAvg = weekAvg(list, end - 7);
  const firstAvg = weekAvg(list, dayNum(list[0].date) + 6);
  const waists = list.filter(e => e.waist);
  return {
    latest, avg, prevAvg,
    weekly: avg !== null && prevAvg !== null ? avg - prevAvg : null,
    sinceStart: avg !== null && firstAvg !== null && end - dayNum(list[0].date) >= 7 ? avg - firstAvg : null,
    waist: waists.length ? waists[waists.length - 1] : null,
    waistFirst: waists.length > 1 ? waists[0] : null,
  };
}

const signed = (v, dp) => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v).toFixed(dp);

function renderBodyView() {
  const dateEl = document.getElementById('bwDate');
  if (!dateEl.value) dateEl.value = todayStr();
  renderSteps();
  const st = bodyStats();
  const statsEl = document.getElementById('bwStats');
  const adviceEl = document.getElementById('bwAdvice');
  const listEl = document.getElementById('bwList');

  if (!st) {
    statsEl.innerHTML = '';
    adviceEl.style.display = 'none';
    listEl.innerHTML = '<div style="padding:1rem 0;font-size:13px;color:var(--text2)">No weigh-ins yet. Log one each morning.</div>';
    buildBodyChart();
    return;
  }

  const weeklyPct = st.weekly !== null ? st.weekly / st.prevAvg * 100 : null;
  const dir = v => v === null ? '' : v < 0 ? ' down' : v > 0 ? ' up' : '';
  statsEl.innerHTML = `
    <div class="stat-card"><div class="stat-label">Latest</div><div class="stat-val">${st.latest.kg.toFixed(1)}kg</div><div class="stat-sub">${fmtDate(st.latest.date)}</div></div>
    <div class="stat-card"><div class="stat-label">7-day avg</div><div class="stat-val">${st.avg !== null ? st.avg.toFixed(1) + 'kg' : '—'}</div><div class="stat-sub">${st.avg !== null ? 'last 7 days' : 'needs 3 weigh-ins'}</div></div>
    <div class="stat-card"><div class="stat-label">Weekly change</div><div class="stat-val">${st.weekly !== null ? signed(st.weekly, 2) + 'kg' : '—'}</div><div class="stat-sub${dir(st.weekly)}">${weeklyPct !== null ? signed(weeklyPct, 2) + '% vs prior week' : 'needs 2 weeks'}</div></div>
    <div class="stat-card"><div class="stat-label">Waist</div><div class="stat-val">${st.waist ? st.waist.waist + 'cm' : '—'}</div><div class="stat-sub${st.waistFirst ? dir(st.waist.waist - st.waistFirst.waist) : ''}">${st.waistFirst ? signed(st.waist.waist - st.waistFirst.waist, 1) + 'cm since start' : st.waist ? fmtDate(st.waist.date) : 'optional, weekly'}</div></div>
    ${st.sinceStart !== null ? `<div class="stat-card" style="grid-column:1/-1"><div class="stat-label">Since start (7-day avg)</div><div class="stat-val">${signed(st.sinceStart, 1)}kg</div><div class="stat-sub">from first week's average</div></div>` : ''}`;

  // Calorie check, using the cut's rules: hold at 0.25–1.0 kg/week loss, otherwise adjust 150–200 kcal.
  if (st.weekly === null) {
    adviceEl.className = 'bw-advice ok';
    adviceEl.textContent = 'Calorie check unlocks after two weeks with at least 3 weigh-ins in each. Ignore the first-week water jump.';
  } else {
    const loss = -st.weekly;
    if (loss < 0.25) {
      adviceEl.className = 'bw-advice';
      adviceEl.textContent = 'Losing ' + Math.max(loss, 0).toFixed(2) + ' kg/week: under target. Drop 150–200 kcal a day, then re-check in two weeks.';
    } else if (loss > 1.0) {
      adviceEl.className = 'bw-advice';
      adviceEl.textContent = 'Losing ' + loss.toFixed(2) + ' kg/week: too fast, muscle is at risk. Add 150–200 kcal a day.';
    } else {
      adviceEl.className = 'bw-advice ok';
      adviceEl.textContent = 'Losing ' + loss.toFixed(2) + ' kg/week: on track. Change nothing.';
    }
  }
  adviceEl.style.display = 'block';

  listEl.innerHTML = state.bodyweight.slice().reverse().slice(0, 90).map(e =>
    `<div class="pr-row"><div><div class="pr-lift">${fmtDate(e.date)}</div>${e.waist ? `<div class="pr-week">waist ${e.waist}cm</div>` : ''}</div>`
    + `<div style="display:flex;align-items:center"><div class="pr-val">${e.kg.toFixed(1)}kg</div><button class="bw-del" onclick="deleteBodyEntry('${e.date}')" aria-label="Delete">×</button></div></div>`
  ).join('');

  buildBodyChart();
}

let bwChartInst = null;
function buildBodyChart() {
  const list = state.bodyweight || [];
  if (bwChartInst) { bwChartInst.destroy(); bwChartInst = null; }
  if (!list.length || typeof Chart === 'undefined') return;
  const byDay = {};
  list.forEach(e => { byDay[dayNum(e.date)] = e.kg; });
  const start = dayNum(list[0].date), end = dayNum(list[list.length - 1].date);
  const labels = [], daily = [], trend = [];
  for (let n = start; n <= end; n++) {
    labels.push(fmtDate(strFromDayNum(n)).replace(/^\w+ /, ''));   // "11 Dec"
    daily.push(byDay[n] !== undefined ? byDay[n] : null);
    trend.push(weekAvg(list, n));
  }
  bwChartInst = new Chart(document.getElementById('bwChart'), {
    type: 'line',
    data: {
      labels,
      datasets: [
        { label: 'Daily', data: daily, showLine: false, pointRadius: 3, pointBackgroundColor: CHART.muted, borderColor: 'transparent' },
        { label: '7-day avg', data: trend, borderColor: CHART.accent, backgroundColor: 'transparent', pointRadius: 0, borderWidth: 2.5, tension: .3, spanGaps: true },
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { display: true, labels: { font: { family: CHART.font, size: 13 }, boxWidth: 10 } },
        tooltip: { callbacks: { label: ctx => ctx.parsed.y !== null ? ctx.dataset.label + ': ' + ctx.parsed.y.toFixed(1) + 'kg' : '' } }
      },
      scales: {
        x: { ticks: { font: { family: CHART.font, size: 13 }, maxRotation: 0, autoSkip: true, maxTicksLimit: 6 }, grid: { display: false } },
        y: { ticks: { font: { family: CHART.font, size: 13 }, callback: v => v + 'kg' }, grid: { color: CHART.grid } }
      }
    }
  });
}

/* ── STEPS AND ACTIVITY ──
   Walking burn (above resting) ≈ 0.5 kcal per kg per km.
   Distance = steps × stride, stride ≈ 0.415 × height. */
function currentKg() {
  return state.bodyweight && state.bodyweight.length ? state.bodyweight[state.bodyweight.length - 1].kg : state.manualKg;
}
function walkKcal(steps) {
  const kg = currentKg();
  if (!kg || !steps) return 0;
  const km = steps * (state.heightCm || 197) * 0.415 / 100 / 1000;
  return 0.5 * kg * km;
}

function saveSteps() {
  const date = document.getElementById('stDate').value || todayStr();
  const n = parseInt(document.getElementById('stSteps').value, 10);
  if (isNaN(n) || n < 0 || n > 100000) { showToast('Enter your step count'); return; }
  const list = (state.steps || []).filter(e => e.date !== date);
  if (n > 0) list.push({ date, steps: n });
  list.sort((a, b) => a.date.localeCompare(b.date));
  state.steps = list;
  saveState();
  document.getElementById('stSteps').value = '';
  renderSteps();
  showToast(n > 0 ? n.toLocaleString() + ' steps saved — ' + fmtDate(date) : 'Steps removed — ' + fmtDate(date));
}

function setHeight(v) {
  const n = parseInt(v, 10);
  if (n >= 100 && n <= 250) { state.heightCm = n; saveState(); renderSteps(); }
}

// Net training burn (above resting: MET − 1) for sessions logged in the last 7 days.
function trainingKcalWindow(endDay) {
  let total = 0;
  Object.entries(state.sessionDates || {}).forEach(([key, date]) => {
    const n = dayNum(date);
    if (n > endDay - 7 && n <= endDay) {
      const b = burnFor(key);
      if (b.kcal) total += (b.met - 1) * b.bw * b.mins / 60;
    }
  });
  return total;
}

function renderSteps() {
  const dEl = document.getElementById('stDate');
  if (!dEl.value) dEl.value = todayStr();
  const hEl = document.getElementById('stHeight');
  if (document.activeElement !== hEl) hEl.value = state.heightCm || '';
  const el = document.getElementById('stStats');
  const list = state.steps || [];
  const end = dayNum(todayStr());
  const week = list.filter(e => { const n = dayNum(e.date); return n > end - 7 && n <= end; });
  const avgSteps = week.length ? week.reduce((a, e) => a + e.steps, 0) / week.length : null;
  const kg = currentKg();
  const walkAvg = avgSteps !== null && kg ? walkKcal(avgSteps) : null;
  const trainAvg = kg ? trainingKcalWindow(end) / 7 : null;
  const latest = list.length ? list[list.length - 1] : null;
  const r10 = v => Math.round(v / 10) * 10;

  el.innerHTML = `
    <div class="stat-card"><div class="stat-label">Steps · 7-day avg</div><div class="stat-val">${avgSteps !== null ? Math.round(avgSteps).toLocaleString() : '—'}</div><div class="stat-sub">${week.length ? week.length + ' day' + (week.length > 1 ? 's' : '') + ' logged' : 'log tonight'}${latest ? ' · last ' + latest.steps.toLocaleString() : ''}</div></div>
    <div class="stat-card"><div class="stat-label">Walking · per day</div><div class="stat-val">${walkAvg !== null ? '≈' + r10(walkAvg) : '—'}</div><div class="stat-sub">${kg ? 'kcal above resting' : 'needs a weigh-in'}</div></div>
    <div class="stat-card" style="grid-column:1/-1"><div class="stat-label">Activity burn · 7-day avg per day</div><div class="stat-val">${walkAvg !== null || trainAvg ? '≈' + r10((walkAvg || 0) + (trainAvg || 0)) + ' kcal' : '—'}</div><div class="stat-sub">walking ≈${walkAvg !== null ? r10(walkAvg) : 0} + training ≈${trainAvg ? r10(trainAvg) : 0} · above resting · already in your 2,500 target, not extra food</div></div>`;
}

/* ── FULL BACKUP / RESTORE ── */
const BACKUP_FIELDS = ['cycle', 'week', 'programme', 'logData', 'currentLift', 'bodyweight', 'sessionDates', 'sessionTimes', 'manualKg', 'steps', 'heightCm'];

function backupAll() {
  const payload = { app: 'ironlog', version: 2, exportedAt: new Date().toISOString() };
  BACKUP_FIELDS.forEach(f => { payload[f] = state[f]; });
  const json = JSON.stringify(payload, null, 2);
  const name = 'ironlog-backup-' + new Date().toISOString().slice(0, 10) + '.json';
  const markDone = () => {
    state.lastBackup = payload.exportedAt; saveState(); renderBackupNote();
    showToast('Backup saved');
  };
  const file = typeof File === 'function' ? new File([json], name, { type: 'application/json' }) : null;
  // On phones, the share sheet is the reliable way to put a file in Files / Drive.
  if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: 'Iron Log backup' }).then(markDone).catch(err => {
      if (err && err.name === 'AbortError') return;   // user closed the share sheet
      downloadFile(json, name); markDone();
    });
  } else { downloadFile(json, name); markDone(); }
}

function downloadFile(text, name) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function restoreFromFile(input) {
  const f = input.files && input.files[0];
  input.value = '';
  if (!f) return;
  const reader = new FileReader();
  reader.onload = () => {
    let data;
    try { data = JSON.parse(reader.result); } catch (e) { showToast('Not a valid backup file'); return; }
    try {
      if (!data || data.app !== 'ironlog' || typeof data.logData !== 'object' || !data.logData) throw new Error('Not an Iron Log backup');
      const programme = validateProgramme(data.programme);
      const sessions = Object.keys(data.logData).length;
      const weighIns = Array.isArray(data.bodyweight) ? data.bodyweight.filter(validBodyEntry) : [];
      const when = data.exportedAt ? new Date(data.exportedAt).toLocaleString() : 'unknown date';
      if (!window.confirm('Restore backup from ' + when + '?\n\n' + programme.length + ' training days, ' + sessions + ' logged sessions, ' + weighIns.length + ' weigh-ins.\n\nThis REPLACES everything currently in Iron Log on this device.')) return;
      state.programme = programme;
      state.logData = data.logData;
      state.cycle = parseInt(data.cycle, 10) || 1;
      state.week = Math.min(4, Math.max(1, parseInt(data.week, 10) || 1));
      if (typeof data.currentLift === 'string') state.currentLift = data.currentLift;
      state.bodyweight = weighIns.sort((a, b) => a.date.localeCompare(b.date));
      state.sessionDates = (data.sessionDates && typeof data.sessionDates === 'object') ? data.sessionDates : {};
      state.sessionTimes = (data.sessionTimes && typeof data.sessionTimes === 'object') ? data.sessionTimes : {};
      state.manualKg = parseFloat(data.manualKg) || null;
      state.steps = Array.isArray(data.steps) ? data.steps.filter(e => e && /^\d{4}-\d{2}-\d{2}$/.test(e.date) && e.steps > 0) : [];
      state.heightCm = parseInt(data.heightCm, 10) || state.heightCm;
      const days = programme.map(d => d.day);
      if (!days.includes(state.currentDay)) state.currentDay = days[0];
      state.openEditDay = null; state.renamingDay = null; state.openNotes = {};
      saveState();
      updateCycleButtons(); buildDayTabs(); renderEditView();
      showToast('Backup restored');
    } catch (e) { showToast(e.message); }
  };
  reader.readAsText(f);
}

function renderBackupNote() {
  const el = document.getElementById('lastBackupNote');
  if (!el) return;
  if (!state.lastBackup) { el.textContent = 'No backup yet. Your logs only exist on this device.'; return; }
  const days = Math.floor((Date.now() - new Date(state.lastBackup)) / 86400000);
  el.textContent = 'Last backup: ' + (days <= 0 ? 'today' : days === 1 ? 'yesterday' : days + ' days ago') + '.';
}

/* ── CYCLE / WEEK DROPDOWNS ── */
function updateCycleButtons() {
  document.getElementById('cycleBtn').textContent = 'C' + state.cycle;
  document.getElementById('weekBtn').textContent = 'W' + state.week;
  // Cycle list grows: always offers every cycle with data, the current one, and the next.
  let highest = state.cycle;
  Object.keys(state.logData).forEach(k => { const m = k.match(/_C(\d+)W\d+$/); if (m) highest = Math.max(highest, parseInt(m[1], 10)); });
  const count = Math.max(4, highest + 1);
  const box = document.getElementById('cycleOptions');
  box.innerHTML = '';
  for (let c = count; c >= 1; c--) {   // newest first so the next cycle is at the top
    const opt = document.createElement('div');
    opt.className = 'cw-option' + (c === state.cycle ? ' selected' : '');
    opt.textContent = 'Cycle ' + c;
    opt.onclick = (ev) => setCycle(c, ev);
    box.appendChild(opt);
  }
  document.querySelectorAll('#weekDropdown .cw-option').forEach(function(el, i) {
    el.classList.toggle('selected', i + 1 === state.week);
  });
}

function toggleDropdown(which, event) {
  event.stopPropagation();
  var cycleDD = document.getElementById('cycleDropdown');
  var weekDD = document.getElementById('weekDropdown');
  var cycleBtn = document.getElementById('cycleBtn');
  var weekBtn = document.getElementById('weekBtn');
  if (which === 'cycle') {
    var isOpen = cycleDD.classList.contains('open');
    cycleDD.classList.toggle('open', !isOpen);
    cycleBtn.classList.toggle('active', !isOpen);
    weekDD.classList.remove('open');
    weekBtn.classList.remove('active');
  } else {
    var isOpen = weekDD.classList.contains('open');
    weekDD.classList.toggle('open', !isOpen);
    weekBtn.classList.toggle('active', !isOpen);
    cycleDD.classList.remove('open');
    cycleBtn.classList.remove('active');
  }
}

function setCycle(c, event) {
  event.stopPropagation();
  state.cycle = c;
  document.getElementById('cycleDropdown').classList.remove('open');
  document.getElementById('cycleBtn').classList.remove('active');
  updateCycleButtons();
  renderLogView();
  if (state.currentView === 'progress') renderProgressView();
  saveState();
  showToast('Cycle ' + c);
}

function setWeek(w, event) {
  event.stopPropagation();
  state.week = w;
  document.getElementById('weekDropdown').classList.remove('open');
  document.getElementById('weekBtn').classList.remove('active');
  updateCycleButtons();
  renderLogView();
  if (state.currentView === 'progress') renderProgressView();
  saveState();
  var labels = ['Build', 'Overload', 'Push', 'Deload'];
  showToast('Week ' + w + ' — ' + labels[w - 1]);
}

// close dropdowns when tapping outside
document.addEventListener('click', function() {
  document.getElementById('cycleDropdown').classList.remove('open');
  document.getElementById('cycleBtn').classList.remove('active');
  document.getElementById('weekDropdown').classList.remove('open');
  document.getElementById('weekBtn').classList.remove('active');
});

/* ── TOAST ── */
function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2500);
}

init();
