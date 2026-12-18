// Cut plan (fit-cut-plan.md): settings, the dated plan (as many weeks as the goal takes) and the Upper A/B/C routines.
// Plan maths lives in cut-calc.js. Calories and macros are the food targets, shared with the Food tab.
//
// Records: 'daily' (daily log), 'checkin' (old weekly check-ins, no longer shown), 'targets' (targets history), config 'cut'.

import { $, $$, esc, icon, toast, today, n0, n1, n2, parseNum, niceDate, fromDay } from './util.js';
import * as store from './store.js';
import { push, page } from './nav.js';
import * as foodUi from './food-ui.js';
import { loadDb, exById } from './gym-data.js';
import {
  CUT_DEFAULTS, CHECK_KEYS, planChecks, PROGRAM_NAME, ROUTINES_REV, routineRecords, planWeeks, weekNumber, startWeightFrom,
  targetsChanged, daysToGoal, planLength, weightTrend, trendOn,
} from './cut-calc.js';
import { addDays } from './stats-calc.js';
import { adaptiveTdee } from './cut-flags.js';
import { dayFacts } from './cut-day.js';


// ---------- data ----------
export function cutSettings() {
  const { id, key, ...c } = store.getConfig('cut', {});
  return { ...CUT_DEFAULTS, ...c };
}
export async function saveCut(patch) {
  const { id, key, ...cur } = store.getConfig('cut', {});
  await store.setConfig('cut', { ...cur, ...patch });
}
export const isSetUp = () => Boolean(cutSettings().startDate);
export const startWeight = (c = cutSettings()) => startWeightFrom(store.all('bodyweight'), c.startDate, c.startWeight);
// Current kcal/macros (food targets) + step target.
export const currentTargets = (c = cutSettings()) => ({ ...(foodUi.targets() || {}), steps: c.steps });

const targetsLog = () => store.all('targets').sort((a, b) => a.day.localeCompare(b.day) || String(a.at || '').localeCompare(String(b.at || '')));

// Logs a targets-history row when kcal/macros/steps differ from the latest one.
export async function recordTargets(next, reason) {
  const log = targetsLog();
  if (!targetsChanged(log[log.length - 1], next)) return;
  await store.put('targets', { day: today(), at: new Date().toISOString(), kcal: next.kcal ?? null, p: next.p ?? null, c: next.c ?? null, f: next.f ?? null, steps: next.steps ?? null, reason });
}

// Maintenance learned from the last 21 days (calories eaten vs trend change); null until 14 days are logged.
export function learnedMaintenance(day = today()) {
  const src = { weights: store.all('bodyweight'), dailies: store.all('daily'), foods: store.all('fitatu-day') };
  return adaptiveTdee(day, { weights: src.weights, kcalOf: (d) => dayFacts(d, src).kcal });
}
// For information only: the targets are always the ones you set.
const maintenanceHtml = () => {
  const m = learnedMaintenance();
  return `<p class="small muted">Maintenance from your data: ${m ? `<b>${n0(m.tdee)} kcal</b> (${m.days} days logged, trend ${m.change > 0 ? '+' : ''}${n1(m.change)} kg)` : 'appears after 14 days of logged calories'}</p>`;
};

// Adds Upper A / B / C (program "Cut 11 weeks") unless they are already there.
export async function addCutRoutines() {
  if (store.all('routine').some((r) => r.program === PROGRAM_NAME)) { toast('The Upper A / B / C routines are already in Gym'); return; }
  await loadDb().catch(() => {});
  const recs = routineRecords(Date.now()).map((r) => ({ ...r, exercises: r.exercises.filter((x) => exById(x.exercise_id)) }));
  await store.putMany('routine', recs);
  toast('Added Upper A, B and C to Gym');
}

// Saved Upper A / B / C from an older plan get the plan's current exercises (kg kept for exercises that stay).
export async function syncCutRoutines() {
  const old = store.all('routine').filter((r) => r.program === PROGRAM_NAME && r.cut && (r.rev || 1) < ROUTINES_REV);
  if (!old.length) return;
  await loadDb().catch(() => {});
  const fresh = routineRecords();
  await store.putMany('routine', old.map((r) => {
    const f = fresh.find((x) => x.cut === r.cut);
    if (!f) return { ...r, rev: ROUTINES_REV };
    const kg = new Map((r.exercises || []).map((x) => [x.exercise_id, x.kg]));
    const exercises = f.exercises.filter((x) => exById(x.exercise_id)).map((x) => ({ ...x, kg: kg.get(x.exercise_id) ?? null }));
    return { ...r, name: f.name, rev: ROUTINES_REV, exercises };
  }));
}

// ---------- settings page ----------
// What each check means, for the list of checks and the summary line.
const CHECK_INFO = {
  weight: ['Morning weigh-in', () => 'Any weight logged that day'],
  kcal: ['Calories', (c, t) => (t.kcal ? `${n0(t.kcal - c.kcalBand)}–${n0(t.kcal + c.kcalBand)} kcal (${n0(t.kcal)} ± ${n0(c.kcalBand)})` : 'Set a calorie target above')],
  protein: ['Protein', (c) => `At least ${n0(c.proteinMin)} g`],
  steps: ['Steps', (c) => `${n0(c.steps)} · yellow from ${n0(c.stepsMin)}`],
  sleep: ['Sleep', (c) => `At least ${n1(c.sleep)} h`],
  gym: ['Gym', (c) => `${n0(c.gymWeek)} a week · judged on the week`],
  cardio: ['Cardio', (c) => `${n0(c.cardioWeek)} a week · ticked by hand`],
};
// Threshold fields shown under a switched-on check.
const CHECK_FIELDS = {
  steps: [['steps', 'Steps a day', 'numeric'], ['stepsMin', 'Yellow from', 'numeric']],
  sleep: [['sleep', 'Sleep (h)', 'decimal']],
  gym: [['gymWeek', 'Gym a week', 'numeric']],
  cardio: [['cardioWeek', 'Cardio a week', 'numeric']],
};

export function openCutSettings() {
  const c0 = cutSettings();
  const t0 = { ...(foodUi.targets() || {}) };
  push((el, s) => {
    const weights = store.all('bodyweight');
    const trend = trendOn(weightTrend(weights), today());
    const sw = startWeightFrom(weights, c0.startDate, null);
    const on = planChecks(c0);
    let rate = +c0.rate;
    const field = (name, label, value, mode = 'decimal') => `<label>${label}<input name="${name}" inputmode="${mode}" value="${esc(value ?? '')}" autocomplete="off"></label>`;
    const rates = [...new Set([0.5, 0.75, 1, rate])].filter((r) => r > 0).sort((a, b) => a - b);
    el.innerHTML = page({ title: 'Cut plan', right: '<button class="primary" id="ct-save">Save</button>', body: `
      <div class="ct-summary" aria-live="polite"><b id="ct-sum-head"></b><p class="small" id="ct-sum-line"></p></div>
      <h3 class="section-title">Goal</h3>
      <div class="card form">
        <div class="form-row"><label>Current weight<input value="${trend != null ? `${n1(trend)} kg · trend` : 'No weigh-ins yet'}" readonly tabindex="-1" class="ct-readonly"></label>
          ${field('goalWeight', 'Goal weight (kg)', c0.goalWeight)}</div>
        <div class="form-row"><label>Start date<input type="date" name="startDate" value="${esc(c0.startDate || '')}"></label>
          ${field('startWeight', 'Start weight (kg)', c0.startWeight ?? '')}</div>
        <p class="tiny muted">Empty start weight = average of your first 3 weigh-ins from the start date${sw ? ` (now ${n1(sw)} kg)` : ''}. Changing the start date moves the whole plan.</p>
        <div><div class="ct-label">Pace</div>
          <div class="seg" id="ct-rate" role="group" aria-label="Pace">${rates.map((r) => `<button type="button" data-v="${r}" class="${r === rate ? 'on' : ''}" aria-pressed="${r === rate}">${n2(r)} kg/wk</button>`).join('')}</div>
          <p class="tiny muted" style="margin-top:6px">Dizzy, exhausted for days or lifts crashing? Use 0.5 kg/wk.</p></div>
      </div>
      <h3 class="section-title">Daily targets</h3>
      <div class="card form">
        <div class="form-row">${field('kcal', 'Calories (kcal)', t0.kcal, 'numeric')}${field('kcalBand', 'Give or take (kcal)', c0.kcalBand, 'numeric')}</div>
        <div class="form-row">${field('p', 'Protein target (g)', t0.p, 'numeric')}${field('proteinMin', 'Counts from (g)', c0.proteinMin, 'numeric')}</div>
        <div class="form-row">${field('f', 'Fat (g, optional)', t0.f, 'numeric')}${field('c', 'Carbs (g, optional)', t0.c, 'numeric')}</div>
        <p class="tiny muted">What you eat comes from Fitatu. Fat and carbs are shown, never judged.</p>
      </div>
      <h3 class="section-title">What makes a green day</h3>
      <div class="card ct-checks">${CHECK_KEYS.map((k) => `<div class="ct-check" data-k="${k}">
        <label class="switch"><span>${CHECK_INFO[k][0]}<span class="tiny muted ct-rule" style="display:block;font-weight:400"></span></span>
          <input type="checkbox" name="chk-${k}" ${on[k] ? 'checked' : ''}></label>
        ${CHECK_FIELDS[k] ? `<div class="form-row ct-thresh" ${on[k] ? '' : 'hidden'}>${CHECK_FIELDS[k].map(([n, l, m]) => field(n, l, c0[n], m)).join('')}</div>` : ''}
      </div>`).join('')}
        <p class="tiny muted" style="margin-top:10px">Green: every check you switched on. Yellow: only steps between the two numbers. Red: anything else. Nothing switched on: days aren't judged, you just see your numbers.</p>
      </div>
      <h3 class="section-title">Extras</h3>
      <div class="card"><label class="switch"><span>Reminders<span class="tiny muted" style="display:block;font-weight:400">8:00 weigh-in, 21:00 food (from Fitatu) and sleep, only if not done yet. Works while the app is open or in the background.</span></span>
        <input type="checkbox" name="reminders" ${c0.reminders ? 'checked' : ''}></label>
        <p class="tiny muted" style="margin-top:10px">Travel days are marked on Today: only the weigh-in and, roughly, calories count.</p></div>
      <h3 class="section-title">Gym</h3>
      <div class="card row between"><div class="grow"><b>Upper A / B / C</b><p class="small muted">3 upper-body routines, rotated A → B → C</p></div>
        <button class="ghost" id="ct-routines">${icon('plus')} Add</button></div>
      <div class="card" style="margin-top:12px">${maintenanceHtml()}</div>` });

    const v = (n) => $(`[name=${n}]`, el)?.value ?? '';
    const nv = (n) => parseNum(v(n));
    const intOr = (n, d, lo, hi) => { const x = nv(n); return x != null && x >= lo && x <= hi ? Math.round(x) : d; };
    // The settings as typed so far (invalid numbers fall back to the saved ones).
    const read = () => ({
      startDate: v('startDate') || null,
      goalWeight: nv('goalWeight'),
      startWeight: nv('startWeight') > 30 ? nv('startWeight') : null,
      rate,
      kcalBand: intOr('kcalBand', c0.kcalBand, 0, 1000),
      proteinMin: intOr('proteinMin', c0.proteinMin, 0, 500),
      steps: intOr('steps', c0.steps, 1, 100000),
      stepsMin: intOr('stepsMin', c0.stepsMin, 0, 100000),
      sleep: nv('sleep') > 0 && nv('sleep') <= 14 ? nv('sleep') : c0.sleep,
      gymWeek: intOr('gymWeek', c0.gymWeek, 1, 7),
      cardioWeek: intOr('cardioWeek', c0.cardioWeek, 1, 7),
      reminders: $('[name=reminders]', el).checked,
      checks: Object.fromEntries(CHECK_KEYS.map((k) => [k, $(`[name=chk-${k}]`, el).checked])),
    });
    const draw = () => {
      const c = { ...c0, ...read() };
      const t = { kcal: nv('kcal') };
      for (const row of $$('.ct-check', el)) {
        const k = row.dataset.k;
        $('.ct-rule', row).textContent = CHECK_INFO[k][1](c, t);
        const th = $('.ct-thresh', row);
        if (th) th.hidden = !c.checks[k];
      }
      const start = c.startWeight || sw || trend;
      const len = c.goalWeight > 0 ? planLength(start, c.goalWeight, c.rate) : null;
      const end = len && c.startDate ? niceDate(fromDay(addDays(c.startDate, len * 7 - 1))) : null;
      $('#ct-sum-head', el).textContent = !start ? 'The plan appears after your first weigh-in'
        : start <= c.goalWeight ? `At your goal: hold ${n1(c.goalWeight)} kg`
          : `${len} week${len === 1 ? '' : 's'} · ${n1(c.goalWeight)} kg${end ? ` around ${end}` : ''}`;
      const names = CHECK_KEYS.filter((k) => c.checks[k]).map((k) => CHECK_INFO[k][0].replace('Morning ', '').toLowerCase());
      $('#ct-sum-line', el).textContent = names.length ? `A green day: ${names.join(', ')}.` : 'Nothing is judged: you only see your numbers.';
    };
    draw();
    el.addEventListener('input', draw);
    el.addEventListener('change', draw);
    $$('#ct-rate button', el).forEach((b) => { b.onclick = () => {
      rate = +b.dataset.v;
      $$('#ct-rate button', el).forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
      draw();
    }; });
    $('#ct-routines', el).onclick = addCutRoutines;
    $('#ct-save', el).onclick = async () => {
      const cut = read();
      if (!(cut.goalWeight > 30 && cut.goalWeight < 300)) { toast('Enter a goal weight in kg'); return; }
      const kcal = nv('kcal');
      if (kcal != null && !(kcal > 800 && kcal < 10000)) { toast('Enter calories between 800 and 10,000'); return; }
      if (cut.checks.kcal && kcal == null) { toast('Enter a calorie target, or switch the calories check off'); return; }
      if (cut.stepsMin > cut.steps) cut.stepsMin = cut.steps;
      if (cut.reminders && typeof Notification !== 'undefined' && Notification.permission === 'default') await Notification.requestPermission().catch(() => {});
      if (cut.reminders && (typeof Notification === 'undefined' || Notification.permission !== 'granted')) toast('Notifications are blocked on this phone: you will get the reminder when you open the app');
      const p = nv('p');
      const targets = kcal == null ? null : { kcal: Math.round(kcal), p: p > 0 ? Math.round(p) : null, c: nv('c') > 0 ? Math.round(nv('c')) : null, f: nv('f') > 0 ? Math.round(nv('f')) : null };
      // Older plans' settings that no longer exist: trackFood became the calories and protein checks; the calorie
      // floor, lifting-day bonus, minimum day and maintenance estimate are gone.
      await saveCut({ ...cut, trackFood: undefined, kcalFloor: undefined, liftDayBonus: undefined, minSteps: undefined, maintenance: undefined, runsFromCut: undefined });
      if (targets) {
        await foodUi.saveSettings({ targets });
        await recordTargets({ ...targets, steps: cut.steps }, 'Edited in settings');
      }
      toast('Cut plan saved');
      s.close();
    };
  });
}

// ---------- plan page ----------
export function openPlan() {
  push((el) => {
    const c = cutSettings();
    const start = startWeight(c);
    const weeks = planWeeks(c, start);
    const cur = weekNumber(c.startDate, today());
    el.innerHTML = page({ title: 'The plan', body: `
      ${!c.startDate ? '<div class="card small muted" style="margin-bottom:12px">Set a start date in the Cut plan settings to date the weeks.</div>'
        : !start ? '<div class="card small muted" style="margin-bottom:12px">Target weights appear after your first morning weigh-in from the start date.</div>' : ''}
      <div class="card stats" style="margin-bottom:12px">
        <div class="stat"><b>${start ? n1(start) : '–'}</b><span>start kg</span></div>
        <div class="stat"><b>${n1(c.goalWeight)}</b><span>goal kg</span></div>
        <div class="stat"><b>${n2(c.rate)}</b><span>kg / week</span></div>
      </div>
      <div class="card" style="margin-bottom:12px">${maintenanceHtml()}</div>
      <div class="stack-sm">${weeks.map((w) => `<div class="card ct-week${w.week === cur ? ' on' : ''}">
        <div class="row between"><b>Week ${w.week} · ${esc(w.phase)}${w.week === cur ? ' <span class="pill accent">Now</span>' : ''}</b>
          <b>${w.target ? `${n1(w.target)} kg` : '—'}</b></div>
        ${w.from ? `<p class="tiny muted">${esc(niceDate(fromDay(w.from)))} – ${esc(niceDate(fromDay(w.to)))}</p>` : ''}
        <p class="small">${esc(w.focus)}</p>
      </div>`).join('')}</div>
      <p class="tiny muted" style="margin:14px 2px">Target = trend weight at the end of the week. Once you are at ${n1(c.goalWeight)} kg, the job is to hold it and get stronger.</p>` });
  });
}

// ---------- Me section ----------
export const meSection = {
  order: 5,
  render(el) {
    const c = cutSettings();
    const wk = weekNumber(c.startDate, today());
    const len = planLength(startWeight(c), c.goalWeight, c.rate);
    const left = daysToGoal(c.startDate, today(), len);
    const t = currentTargets(c);
    el.innerHTML = `<h3 class="section-title" style="margin-top:4px">Cut plan</h3>
      <div class="card"><div class="card-head" style="margin-bottom:6px"><h2>${c.startDate ? (wk ? (len && wk > len ? `Week ${wk} · plan finished` : `Week ${wk}${len ? ` of ${len}` : ''}`) : `Starts ${esc(niceDate(fromDay(c.startDate)))}`) : 'Not set up'}</h2>
        <button class="link" id="ct-edit">${c.startDate ? 'Edit' : 'Set up'}</button></div>
        <p class="small muted">Goal ${n1(c.goalWeight)} kg at ${n2(c.rate)} kg/week${c.startDate && wk && left != null && wk <= len ? ` · ${n0(left)} days to go` : ''}${t.kcal ? ` · ${n0(t.kcal)} kcal` : ''}${t.p ? `, ${n0(t.p)} g protein` : ''}</p>
        <p class="small muted">A green day: ${esc(CHECK_KEYS.filter((k) => planChecks(c)[k]).join(', ') || 'nothing judged')}</p>
        <div style="margin-top:8px">${maintenanceHtml()}</div>
        <button class="ghost block" id="ct-plan" style="margin-top:12px">${icon('list')} View the plan</button></div>`;
    $('#ct-edit', el).onclick = openCutSettings;
    $('#ct-plan', el).onclick = openPlan;
  },
};
