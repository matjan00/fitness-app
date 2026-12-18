// Cut plan "Today" card at the top of Home: week / phase / days to goal, today's session with a Start button,
// the daily checklist (each value entered in a few seconds), day status (from the checks switched on in the plan
// settings), the travel-day switch and streaks.

import { $, $$, esc, icon, toast, today, n0, n1, parseNum, addDays, local } from './util.js';
import * as store from './store.js';
import { push, sheet } from './nav.js';
import * as fitatu from './fitatu.js';
import { startWorkout } from './gym-workout.js';
import { cutSettings, currentTargets, openCutSettings, openPlan, addCutRoutines, syncCutRoutines, startWeight, isSetUp } from './cut.js';
import { PROGRAM_NAME, weekNumber, daysToGoal, planLength, daysBetween, weightTrend, trendOn, targetWeight, planChecks, projectedWeight } from './cut-calc.js';
import { redFlags, isLogged } from './cut-flags.js';
import { sessionFor, sessionDone, dayFacts, dayStatus, handStepsPatch, streak, weekTraining, weekCardio, TRAIN_CHOICES, SESSION_LABEL } from './cut-day.js';

const STATUS = { green: ['Green day', 'up'], yellow: ['Yellow day', 'gold'], red: ['Red day', 'down'], open: ['In progress', ''], none: ['Not judged', ''] };

// ---------- data ----------
const routineCut = (id) => store.get(id)?.cut || null;
export function sources() {
  return {
    weights: store.all('bodyweight'), dailies: store.all('daily'), foods: store.all('fitatu-day'), // food: Fitatu, or totals corrected by hand
    workouts: store.all('workout'), routineCut,
  };
}
export async function saveDaily(day, patch) {
  const cur = store.all('daily').find((d) => d.day === day);
  await store.put('daily', { ...(cur || {}), ...patch, day });
}
async function saveWeight(day, kg) {
  const cur = store.all('bodyweight').find((e) => e.day === day);
  await store.put('bodyweight', { ...(cur ? { id: cur.id } : {}), day, kg: Math.round(kg * 100) / 100 });
}

// Status of any day (shared with the streaks).
export function statusOf(day, src = sources(), cfg = cutSettings(), kcalTarget = currentTargets(cfg).kcal) {
  const f = dayFacts(day, src);
  const goal = { lift: cfg.gymWeek };
  const session = sessionFor(day, { workouts: src.workouts, routineCut, dailies: src.dailies, goal });
  const done = sessionDone(session.kind, day, src);
  const week = weekTraining(day, { ...src, goal });
  const cardio = weekCardio(day, { dailies: src.dailies, goal: cfg.cardioWeek });
  return { facts: f, session, done, week, cardio, ...dayStatus(f, { kcalTarget, cfg, session, done, week, cardio, isToday: day === today() }) };
}

// ---------- quick entry sheets ----------
// fields: [{ name, label, value, mode }]; onSave(values) gets numbers (or null for empty fields).
// extra: optional { label, run(sheet) } button above the fields.
function entrySheet(title, fields, onSave, note = '', extra = null) {
  push((el, s) => {
    el.innerHTML = sheet({ title, body: `<form class="form ct-entry">
      ${note ? `<p class="small muted">${esc(note)}</p>` : ''}
      ${extra ? `<button type="button" class="ghost block" data-a="extra" style="margin:4px 0 12px">${icon('sync')} ${esc(extra.label)}</button>` : ''}
      <div class="form-row">${fields.map((f) => `<label>${esc(f.label)}<input name="${f.name}" inputmode="${f.mode || 'decimal'}" value="${esc(f.value ?? '')}" autocomplete="off"></label>`).join('')}</div>
      <div class="sheet-actions" style="margin-top:14px"><button type="button" class="ghost" data-a="no">Cancel</button><button type="submit" class="primary">Save</button></div></form>` });
    const form = $('form', el);
    setTimeout(() => form.elements[0]?.focus(), 250);
    $('[data-a=no]', el).onclick = () => s.close();
    $('[data-a=extra]', el)?.addEventListener('click', (e) => extra.run(s, e.currentTarget));
    form.onsubmit = async (e) => {
      e.preventDefault();
      const v = Object.fromEntries(fields.map((f) => [f.name, parseNum(form.elements[f.name].value)]));
      if ((await onSave(v)) === false) return;
      s.close();
    };
  }, { sheet: true });
}

function editItem(key, day, f) {
  const daily = (patch) => saveDaily(day, patch);
  if (key === 'weight') {
    return entrySheet('Morning weight', [{ name: 'kg', label: 'Weight (kg)', value: f.weight }], async (v) => {
      if (!(v.kg > 20 && v.kg < 400)) { toast('Enter your weight in kg'); return false; }
      await saveWeight(day, v.kg);
    });
  }
  if (key === 'sleep') {
    return entrySheet('Sleep last night', [{ name: 'h', label: 'Hours', value: f.sleep }], async (v) => {
      if (v.h != null && !(v.h >= 0 && v.h <= 16)) { toast('Enter hours, e.g. 7.5'); return false; }
      await daily({ sleepHours: v.h, sleepSource: null }); // typed by hand: the Garmin sync leaves it alone
    });
  }
  if (key === 'steps') {
    const note = f.stepsPhone != null
      ? `Your phone counted ${n0(f.stepsPhone)}. Steps you add here go on top.`
      : 'Only steps your phone did not count (e.g. walking without it). The phone\'s count is added to this the morning after.';
    return entrySheet('Steps added by hand', [{ name: 'n', label: 'Steps', value: f.stepsExtra, mode: 'numeric' }], async (v) => {
      if (v.n != null && !(v.n >= 0 && v.n <= 100000)) { toast('Enter a number of steps'); return false; }
      const cur = store.all('daily').find((d) => d.day === day);
      await daily(handStepsPatch(cur, v.n == null ? null : Math.round(v.n)));
    }, note);
  }
  // food: logged in Fitatu and synced in; the fields only correct a day Fitatu got wrong (empty = use Fitatu)
  const hand = f.foodSource === 'hand';
  const fit = store.all('fitatu-day').find((x) => x.day === day);
  const fromFitatu = fit ? `Fitatu: ${n0(fit.kcal)} kcal · P ${n0(fit.p)} g · C ${n0(fit.c)} g · F ${n0(fit.f)} g.` : 'Nothing from Fitatu for this day.';
  return entrySheet('Food', [
    { name: 'kcal', label: 'Calories (kcal)', value: hand ? f.kcal : null, mode: 'numeric' }, { name: 'p', label: 'Protein (g)', value: hand ? f.p : null, mode: 'numeric' },
    { name: 'c', label: 'Carbs (g)', value: hand ? f.c : null, mode: 'numeric' }, { name: 'f', label: 'Fat (g)', value: hand ? f.f : null, mode: 'numeric' },
  ], async (v) => { await daily({ kcal: v.kcal, p: v.p, c: v.c, f: v.f }); },
  `Log food in Fitatu; it syncs here every 15 minutes. ${fromFitatu} Fill these in only if Fitatu is wrong for this day; empty fields use Fitatu.`,
  { label: 'Refresh from Fitatu', run: async (s, btn) => {
    btn.disabled = true;
    const r = await fitatu.refresh();
    if (!r.ok) { toast(r.error, 5000); btn.disabled = false; return; }
    toast('Fitatu synced');
    s.close();
  } });
}

// ---------- day type: normal / travel ----------
function dayTypeHtml(f) {
  const type = f.travel ? 'travel' : 'normal';
  const hint = type === 'travel' ? 'Travel day: only the morning weigh-in and, roughly, calories count. Steps, sleep and training never count against it.'
    : 'Away for work or travelling? Make it a travel day.';
  return `<div class="seg ct-daytype" style="margin-top:12px" role="group" aria-label="Day type">${['normal', 'travel'].map((t) => `<button type="button" data-t="${t}" class="${t === type ? 'on' : ''}" aria-pressed="${t === type}">${t === 'normal' ? 'Normal day' : 'Travel day'}</button>`).join('')}</div>
    <p class="tiny muted" style="margin-top:6px">${esc(hint)}</p>`;
}
function bindDayType(el, day) {
  $$('.ct-daytype button', el).forEach((b) => { b.onclick = () => saveDaily(day, { travel: b.dataset.t === 'travel' }); });
}

// Mark (or clear) a range of upcoming days as travel days.
function planTravel() {
  const upcoming = store.all('daily').filter((d) => d.travel && d.day >= today()).map((d) => d.day).sort();
  push((el, s) => {
    el.innerHTML = sheet({ title: 'Travel days', body: `<form class="form ct-entry">
      <p class="small muted">On travel days only the morning weigh-in and, roughly, calories count. Steps, sleep and training never count against them.</p>
      <div class="form-row"><label>From<input type="date" name="from" value="${today()}" required></label><label>To<input type="date" name="to" value="${today()}" required></label></div>
      ${upcoming.length ? `<p class="small">Planned: ${esc(upcoming.map((d) => new Date(`${d}T12:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })).join(', '))}</p>` : ''}
      <div class="sheet-actions" style="margin-top:12px"><button type="button" class="ghost" data-a="clear">Clear these days</button><button type="submit" class="primary">Mark as travel</button></div></form>` });
    const form = $('form', el);
    const days = () => {
      const a = form.from.value, b = form.to.value;
      if (!a || !b || b < a) { toast('Pick a start and an end date'); return null; }
      const out = [];
      for (let d = a; d <= b && out.length < 60; d = addDays(d, 1)) out.push(d);
      return out;
    };
    const apply = async (travel) => {
      const list = days();
      if (!list) return;
      for (const d of list) await saveDaily(d, { travel });
      toast(travel ? `${list.length} travel day${list.length > 1 ? 's' : ''} marked` : 'Travel days cleared');
      s.close();
    };
    form.onsubmit = (e) => { e.preventDefault(); apply(true); };
    $('[data-a=clear]', el).onclick = () => apply(false);
  }, { sheet: true });
}

// ---------- the card ----------
// Today's pick (Gym / No training) and the week's 3 gym sessions: done so far and whether it still fits.
function trainingHtml(st, day, src) {
  const w = st.week; // counts include today
  const freeToday = !st.done && !sessionDone('lift', day, src);
  const need = w.liftLeft;
  const days = w.daysLeft + (freeToday ? 1 : 0);
  const sum = `Gym ${w.lift}/${w.goal.lift}`;
  const line = w.complete ? `${sum} · week done`
    : need <= days ? `${sum} · ${need} to go in ${days} day${days === 1 ? '' : 's'}, on track`
      : `${sum} · ${need} to go but only ${days} day${days === 1 ? '' : 's'} left`;
  const sel = st.session.chosen || st.done ? st.session.choice : null;
  const label = Object.fromEntries(TRAIN_CHOICES)[st.session.choice];
  return `<div class="row between" style="margin:2px 0 6px"><h3 class="ct-sub">Today's training</h3>
      ${sel ? '' : `<span class="tiny muted">Suggested: ${esc(label)}</span>`}</div>
    <div class="seg ct-train" role="group" aria-label="Today's training">${TRAIN_CHOICES.map(([v, t]) => `<button type="button" data-v="${v}" class="${v === sel ? 'on' : ''}" aria-pressed="${v === sel}">${t}</button>`).join('')}</div>
    <p class="tiny ${need > days ? 'warn' : 'muted'} ct-weekline">${esc(line)}</p>`;
}

// Cardio (stairs / bike), ticked by hand: today's tick and the week's count, on track like the gym.
function cardioHtml(st, day, src) {
  const w = st.cardio;
  if (!w || !(w.goal > 0)) return '';
  const raw = src.dailies.find((d) => d && d.day === day)?.cardio;
  const days = w.daysLeft + (raw === true ? 0 : 1); // today still counts while it isn't ticked
  const sum = `Cardio ${w.done}/${w.goal}`;
  const line = w.complete ? `${sum} · week done`
    : w.left <= days ? `${sum} · ${w.left} to go in ${days} day${days === 1 ? '' : 's'}, on track`
      : `${sum} · ${w.left} to go but only ${days} day${days === 1 ? '' : 's'} left`;
  const what = st.session.choice === 'lift' ? 'Stairs, 25 min after the gym' : 'Stairs or bike, 50 min';
  return `<div class="row between" style="margin:14px 0 6px"><h3 class="ct-sub">Cardio</h3><span class="tiny muted">${esc(what)}</span></div>
    <div class="seg ct-cardio" role="group" aria-label="Cardio today">${[[true, 'Done'], [false, 'Not done']].map(([v, t]) => `<button type="button" data-v="${v}" class="${raw === v ? 'on' : ''}" aria-pressed="${raw === v}">${t}</button>`).join('')}</div>
    <p class="tiny ${w.left > days ? 'warn' : 'muted'} ct-weekline">${esc(line)}</p>`;
}

// ---------- the hero ("Quiet" design) ----------
// One ring: how far the trend weight has come from the start to the goal, the trend in the middle, and one line
// on the plan. Under it three figures (calories and protein still to eat, sleep), one dot per check of the day
// and the next workout as a white pill.
const RING_R = 118;
const RING_C = 2 * Math.PI * RING_R;
function heroHtml({ c, f, st, tg, trend, start, day, wk, len }) {
  const kg = trend ?? f.weight;
  const plan = start ? projectedWeight(c, start, day) : null;
  const diff = kg != null && plan != null ? Math.round((kg - plan) * 10) / 10 : null;
  const tone = diff == null ? 'none' : diff > 0.2 ? 'warn' : 'ok';
  const planLine = wk === 0 ? `Starts in ${daysBetween(day, c.startDate)} day${daysBetween(day, c.startDate) === 1 ? '' : 's'}`
    : diff == null ? 'Weigh in to see the plan'
      : diff > 0.2 ? `${n1(diff)} kg behind plan` : diff < -0.2 ? `${n1(-diff)} kg ahead of plan` : 'On plan';
  const frac = start && kg != null && start > c.goalWeight ? Math.min(1, Math.max(0, (start - kg) / (start - c.goalWeight))) : 0;
  const toGo = kg != null ? Math.max(0, kg - c.goalWeight) : null;
  const kcalLeft = tg.kcal ? tg.kcal - (f.kcal || 0) : null;
  const pLeft = tg.p ? Math.max(0, tg.p - (f.p || 0)) : null;
  const on = planChecks(c);
  const fig = (val, unit, label, cls = '') => `<div class="qt-fig"><b>${val}${unit && val !== '–' ? `<small> ${unit}</small>` : ''}</b><span class="${cls}">${label}</span></div>`;
  const sleepCls = f.sleep == null ? '' : on.sleep && f.sleep < c.sleep ? 'warn' : '';
  const dots = st.checks.map((x) => `<span class="qt-dot ${x.ok ? 'ok' : x.warn ? 'warn' : ''}" title="${esc(x.label)}"></span>`).join('');
  return `<section class="qt-hero qt-${tone}">
    <div class="qt-ring">
      <svg viewBox="0 0 260 260" role="img" aria-label="${kg != null ? `${n1(kg)} kg, ${Math.round(frac * 100)}% of the way to ${n1(c.goalWeight)} kg` : 'No weigh-ins yet'}">
        <circle cx="130" cy="130" r="${RING_R}" class="qt-track"/>
        <circle cx="130" cy="130" r="${RING_R}" class="qt-arc" stroke-dasharray="${(RING_C * frac).toFixed(1)} ${RING_C.toFixed(1)}" transform="rotate(-90 130 130)"/>
      </svg>
      <button class="qt-center" id="ct-plan" aria-label="The plan">
        <span class="qt-kg">${kg == null ? '–' : n1(kg)}</span>
        <span class="qt-sub">${kg == null ? 'no weigh-in yet' : `kg${toGo ? ` · ${n1(toGo)} to go` : ' · at goal'}`}</span>
        <span class="qt-plan">${esc(planLine)}</span>
      </button>
    </div>
    <div class="qt-figs">
      ${fig(kcalLeft == null ? '–' : n0(Math.abs(kcalLeft)), '', kcalLeft != null && kcalLeft < 0 ? 'kcal over' : 'kcal left', kcalLeft != null && kcalLeft < 0 ? 'warn' : '')}
      ${fig(pLeft == null ? '–' : n0(pLeft), 'g', 'protein to go')}
      ${fig(f.sleep == null ? '–' : n1(f.sleep), 'h', 'sleep', sleepCls)}
    </div>
    ${dots ? `<button class="qt-dots" id="ct-day" aria-label="Today's checks: ${st.checks.filter((x) => x.ok).length} of ${st.checks.length} met. Open the day">${dots}</button>` : ''}
    <p class="qt-week tiny muted">${wk > 0 && len ? `Week ${wk} of ${len} · ` : ''}goal ${n1(c.goalWeight)} kg${STATUS[st.status] && st.status !== 'open' && st.status !== 'none' ? ` · ${STATUS[st.status][0].toLowerCase()}` : ''}</p>
  </section>`;
}

// The next workout as a white pill (a plain line once it's done or on a day without training).
function nextHtml(st) {
  const w = st.week;
  const count = `gym ${w.lift} of ${w.goal.lift}`;
  const sess = st.session;
  if (sess.kind === 'lift' && !st.done) {
    return `<button class="qt-pill" id="ct-start"><span><b>${esc(sess.routine.name)}</b><span> · ${count}</span></span><span class="qt-play">${icon('play')}</span></button>`;
  }
  const what = sess.kind === 'lift' ? `${icon('check')} ${esc(sess.did?.name || sess.routine?.name || 'Workout')} done` : sess.kind === 'travel' ? 'Travel day' : 'No training today';
  return `<p class="qt-next">${what} · ${count}</p>`;
}

function render(el) {
  const c = cutSettings();
  if (!c.startDate) {
    el.innerHTML = `<div class="card ct-today"><div class="card-head"><h2>Cut plan</h2></div>
      <p class="small muted">A daily checklist, workouts that progress from what you actually lift, and a weekly training goal.</p>
      <button class="ghost block" id="ct-setup" style="margin-top:12px">Set up the plan</button></div>`;
    $('#ct-setup', el).onclick = openCutSettings;
    return;
  }
  const day = today();
  const src = sources();
  const tg = currentTargets(c);
  const st = statusOf(day, src, c, tg.kcal);
  const f = st.facts;
  const flags = redFlags(day, src, c, startWeight(c));
  const start = startWeight(c);
  const trend = trendOn(weightTrend(src.weights), day);
  const wk = weekNumber(c.startDate, day);
  const len = planLength(start, c.goalWeight, c.rate);
  const inWeeks = wk >= 1 && (!len || wk <= len); // inside the plan's weeks (length unknown until the first weigh-in)
  const left = inWeeks ? daysToGoal(c.startDate, day, len) : null;

  // streaks (only days since the start count)
  const inPlan = (d) => d >= c.startDate;
  const on = planChecks(c);
  const greenStreak = streak(day, (d) => inPlan(d) && statusOf(d, src, c, tg.kcal).status === 'green');
  const proteinStreak = streak(day, (d) => { if (!inPlan(d)) return false; const fx = dayFacts(d, src); return fx.travel || (fx.p ?? 0) >= c.proteinMin; });
  const weighStreak = streak(day, (d) => inPlan(d) && src.weights.some((e) => e && e.day === d));
  const [stLabel, stCls] = STATUS[st.status];
  const v = (x, unit = '') => (x == null ? '<span class="ct-add">Add</span>' : `${x}${unit}`);
  const ok = (key) => st.checks.find((x) => x.key === key);
  // The icon says whether something is entered (+ = add it, ✓ = entered); the colour says whether it hits
  // the target (green), is close or short (amber).
  const row = (key, label, value, extra = '', has = false) => {
    // Food covers two checks (calories and protein): amber unless both are met.
    const chk = key === 'food' ? { ok: ['kcal', 'protein'].every((k) => !ok(k) || ok(k).ok), label: [ok('kcal')?.label, ok('protein')?.label].filter(Boolean).join(' · ') } : ok(key);
    const cls = !has ? '' : !chk || chk.ok ? 'ok' : 'warn';
    return `<button class="list-item ct-item" data-k="${key}"><span class="ct-tick ${cls}">${icon(has ? 'check' : 'plus')}</span>
      <div class="grow"><b>${label}</b><div class="sub">${esc(extra || (key === 'weight' && !chk?.ok ? 'Morning, before food' : chk?.label) || '')}</div></div><span class="ct-val">${value}</span></button>`;
  };
  const food = f.kcal == null && f.p == null ? v(null) : `${f.kcal == null ? '–' : n0(f.kcal)} kcal · P ${f.p == null ? '–' : n0(f.p)}`;

  el.innerHTML = `${heroHtml({ c, f, st, tg, trend, start, day, wk, len })}
    ${wk > 0 ? nextHtml(st) : ''}
    <div class="ct-today">
    ${flags.length ? `<details class="ct-flags"><summary>${icon('flag')} ${flags.length === 1 ? esc(flags[0].text) : `${flags.length} things to fix`}</summary>
      ${flags.length > 1 ? flags.map((x) => `<p>${esc(x.text)}</p>`).join('') : ''}</details>` : ''}
    ${wk > 0 && !f.travel ? trainingHtml(st, day, src) : ''}
    ${wk > 0 && !f.travel ? cardioHtml(st, day, src) : ''}
    <div class="row between" style="margin:22px 0 4px"><h3 class="ct-sub">Log today</h3><span class="pill ${stCls}">${stLabel}</span></div>
    <div class="list">
      ${row('weight', 'Weight', v(f.weight == null ? null : n1(f.weight), ' kg'), trend != null ? `trend ${n1(trend)} kg${inWeeks && start ? ` · target ${n1(targetWeight(start, c.goalWeight, c.rate, wk))} by ${new Date(`${addDays(c.startDate, wk * 7 - 1)}T12:00`).toLocaleDateString('en-GB', { weekday: 'short' })}` : ''}` : '', f.weight != null)}
      ${row('sleep', 'Sleep', v(f.sleep == null ? null : n1(f.sleep), ' h'), '', f.sleep != null)}
      ${row('steps', 'Steps', v(f.steps == null ? null : n0(f.steps)), f.stepsPhone != null && f.stepsExtra ? `phone ${n0(f.stepsPhone)} + ${n0(f.stepsExtra)} by hand · goal ${n0(c.steps)}` : `Phone's count arrives the next morning · tap to add steps by hand`, f.steps != null)}
      ${row('food', 'Food', food, foodSub(f), f.kcal != null || f.p != null)}
    </div>
    ${dayTypeHtml(f)}
    <div class="row between ct-links"><button class="link small" id="ct-yday">Edit yesterday</button><button class="link small" id="ct-trip">Plan travel days</button></div>
    <div class="stats" style="margin-top:12px">
      ${st.checks.length || greenStreak ? `<div class="stat"><b>${greenStreak}</b><span>green days</span></div>` : ''}
      ${on.protein ? `<div class="stat"><b>${proteinStreak}</b><span>protein days</span></div>` : ''}
      <div class="stat"><b>${weighStreak}</b><span>weigh-ins</span></div>
    </div></div>`;

  $('#ct-plan', el).onclick = openPlan;
  $('#ct-day', el)?.addEventListener('click', () => openDay(day));
  $$('.ct-item', el).forEach((b) => { b.onclick = () => editItem(b.dataset.k, day, f); });
  bindDayType(el, day);
  $$('.ct-train button', el).forEach((b) => { b.onclick = () => saveDaily(day, { train: b.dataset.v }); });
  $$('.ct-cardio button', el).forEach((b) => { b.onclick = () => saveDaily(day, { cardio: b.dataset.v === 'true' }); });
  $('#ct-trip', el).onclick = planTravel;
  $('#ct-yday', el).onclick = () => openDay(addDays(day, -1));
  $('#ct-start', el)?.addEventListener('click', async () => {
    await syncCutRoutines();
    let r = store.all('routine').find((x) => x.program === PROGRAM_NAME && x.cut === st.session.letter);
    if (!r) { await addCutRoutines(); r = store.all('routine').find((x) => x.program === PROGRAM_NAME && x.cut === st.session.letter); }
    if (r) startWorkout(r);
  });
}

// A past day as a page: the same checklist, editable.
export function openDay(day) {
  push((el) => {
    const draw = () => {
      const st = statusOf(day);
      const f = st.facts;
      const [stLabel, stCls] = STATUS[st.status];
      el.innerHTML = sheet({ title: new Date(`${day}T12:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' }), body: `
        <div class="row between" style="margin-bottom:8px"><span class="small muted">${st.session.chosen || st.done || day >= today() ? `${esc(SESSION_LABEL[st.session.kind])}${st.session.routine ? ` (${esc(st.session.routine.name)})` : ''}` : 'No training'}</span><span class="pill ${stCls}">${stLabel}</span></div>
        <div class="list">${st.checks.map((x) => `<div class="list-item"><span class="ct-tick ${x.ok ? 'ok' : x.warn ? 'warn' : ''}">${icon(x.ok ? 'check' : 'close')}</span><div class="grow">${esc(x.label)}</div></div>`).join('')}</div>
        <div class="fab-row" style="margin-top:12px;flex-wrap:wrap">
          <button class="ghost" data-k="weight">Weight${f.weight != null ? ` ${n1(f.weight)}` : ''}</button>
          <button class="ghost" data-k="sleep">Sleep${f.sleep != null ? ` ${n1(f.sleep)} h` : ''}</button>
          <button class="ghost" data-k="steps">Steps${f.steps != null ? ` ${n0(f.steps)}` : ''}</button>
          <button class="ghost" data-c="cardio" aria-pressed="${f.cardio}">${f.cardio ? `${icon('check')} Cardio done` : 'Cardio not done'}</button>
          <button class="ghost" data-k="food">Food${f.kcal != null ? ` ${n0(f.kcal)}` : ''}</button>
        </div>
        ${dayTypeHtml(f)}` });
      $$('[data-k]', el).forEach((b) => { b.onclick = () => editItem(b.dataset.k, day, f); });
      $('[data-c=cardio]', el).onclick = () => saveDaily(day, { cardio: !f.cardio });
      bindDayType(el, day);
    };
    draw();
    const off = store.onChange(() => { if (el.isConnected) draw(); else off(); });
  }, { sheet: true });
}

export const homeCard = { order: 0, render };

// "Log yesterday" first when yesterday (inside the plan) has nothing logged; asked once per day.
export function init() {
  setTimeout(() => {
    const c = cutSettings();
    const y = addDays(today(), -1);
    if (!c.startDate || y < c.startDate || local.get('cut.askedYesterday') === today()) return;
    if (!isLogged(y, sources())) {
      local.set('cut.askedYesterday', today());
      toast('Yesterday is not logged yet');
      openDay(y);
      return;
    }
    const msg = reminderText();
    if (msg) toast(msg, 4500);
  }, 600);
  setTimeout(() => syncCutRoutines().catch(() => {}), 1500);
  scheduleReminders();
}

// Food row subtitle: where the numbers come from and how fresh Fitatu is.
function foodSub(f) {
  if (f.foodSource === 'hand') return 'Corrected by hand · tap to use Fitatu again';
  const fr = fitatu.freshness();
  if (fr.state === 'error' || fr.state === 'none') return fr.text;
  return f.foodSource === 'fitatu' ? fr.text : `Log food in Fitatu · ${fr.text}`;
}

// ---------- reminders ----------
// Morning: weigh-in. Evening: food (from Fitatu) and sleep. Shown as a prompt when the app opens; as a phone
// notification at 8:00 and 21:00 when switched on (only while the app is open or in the background —
// a web app can't wake itself up once the phone has closed it).
function reminderText(day = today(), hour = new Date().getHours()) {
  if (!isSetUp() || day < cutSettings().startDate) return '';
  const f = dayFacts(day, sources());
  if (hour >= 5 && hour < 12 && f.weight == null) return 'Morning weigh-in: after the bathroom, before food.';
  if (hour >= 19) {
    const miss = [f.kcal == null && 'food (log it in Fitatu)', f.sleep == null && 'sleep'].filter(Boolean);
    if (miss.length) return `Evening log: ${miss.join(', ')} still missing for today.`;
  }
  return '';
}
const timers = [];
function scheduleReminders() {
  timers.splice(0).forEach(clearTimeout);
  if (!cutSettings().reminders || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  for (const h of [8, 21]) {
    const at = new Date();
    at.setHours(h, 0, 0, 0);
    if (at <= new Date()) at.setDate(at.getDate() + 1);
    timers.push(setTimeout(async () => {
      const msg = reminderText(today(), h);
      if (msg) {
        try { (await navigator.serviceWorker?.ready)?.showNotification('Fit', { body: msg, icon: 'icon-192.png', tag: `cut-${h}` }); }
        catch { try { new Notification('Fit', { body: msg }); } catch { /* not allowed */ } }
      }
      scheduleReminders();
    }, at - new Date()));
  }
}
export { scheduleReminders };

