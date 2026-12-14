import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextLift, sessionFor, sessionDone, dayFacts, dayStatus, streak, liftLetter, handStepsPatch } from '../docs/cut-day.js';
import { planChecks } from '../docs/cut-calc.js';

const W = (day, name, extra = {}) => ({ name, started_at: `${day}T10:00:00`, ended_at: `${day}T11:00:00`, ...extra });

test('rotation never skips: next lift follows the last finished A/B/C workout', () => {
  assert.equal(nextLift([], '2026-10-12'), 'A');
  assert.equal(nextLift([W('2026-10-12', 'Upper A')], '2026-10-14'), 'B');
  assert.equal(nextLift([W('2026-10-12', 'Upper A'), W('2026-10-14', 'Upper B'), W('2026-10-16', 'Upper C')], '2026-10-19'), 'A');
  // B missed on Wednesday → B is still next on Friday
  assert.equal(nextLift([W('2026-10-12', 'Upper A')], '2026-10-16'), 'B');
  // unfinished and same-day workouts don't count; other workouts are ignored
  assert.equal(nextLift([W('2026-10-12', 'Upper A'), { name: 'Upper B', started_at: '2026-10-13T10:00:00' }, W('2026-10-13', 'Arms')], '2026-10-14'), 'B');
  assert.equal(nextLift([W('2026-10-14', 'Upper A')], '2026-10-14'), 'A');
  // routine link wins over the name
  assert.equal(liftLetter({ routine_id: 'r1', name: 'x' }, (id) => (id === 'r1' ? 'C' : null)), 'C');
});

test('sessionFor: your pick wins, else what you did, else the suggestion', () => {
  // nothing done, nothing picked → gym (the week still needs sessions)
  const s = sessionFor('2026-10-12');
  assert.equal(s.kind, 'lift');
  assert.equal(s.chosen, false);
  assert.equal(s.routine.name, 'Upper A');
  // picks
  assert.equal(sessionFor('2026-10-12', { dailies: [{ day: '2026-10-12', train: 'run' }] }).kind, 'lift'); // old run picks count as no pick
  assert.equal(sessionFor('2026-10-12', { dailies: [{ day: '2026-10-12', train: 'none' }] }).kind, 'rest');
  assert.equal(sessionFor('2026-10-12', { dailies: [{ day: '2026-10-12', train: 'lift' }] }).chosen, true);
  assert.equal(sessionFor('2026-10-14', { workouts: [W('2026-10-12', 'Upper A')], dailies: [{ day: '2026-10-14', train: 'lift' }] }).letter, 'B');
});

test('weekly goal: 3 gym on any days, judged by whether it still fits', async () => {
  const { weekTraining, suggestTraining } = await import('../docs/cut-day.js');
  // Mon 12 – Sun 18. Gym Mon; as of Wed evening 2 sessions are left for Thu–Sun.
  const src = { workouts: [W('2026-10-12', 'Upper A')] };
  const w = weekTraining('2026-10-14', src);
  assert.deepEqual([w.lift, w.liftLeft, w.daysLeft, w.onTrack, w.goal.lift], [1, 2, 4, true, 3]);
  // nothing until Friday evening: 3 left, 2 days → behind
  assert.equal(weekTraining('2026-10-16').onTrack, false);
  // exactly enough days still counts as on track; a complete week is complete
  assert.equal(weekTraining('2026-10-15', { workouts: [W('2026-10-12', 'Upper A')] }).onTrack, true);
  const full = { workouts: ['12', '14', '16'].map((d) => W(`2026-10-${d}`, 'Upper A')) };
  assert.equal(weekTraining('2026-10-16', full).complete, true);
  // two sessions on one day count once
  assert.equal(weekTraining('2026-10-12', { workouts: [W('2026-10-12', 'Upper A'), W('2026-10-12', 'Arms')] }).lift, 1);
  // travel days keep the full goal, but they aren't days left
  const away = weekTraining('2026-10-14', { dailies: ['2026-10-16', '2026-10-17', '2026-10-18'].map((day) => ({ day, travel: true })) });
  assert.deepEqual([away.goal.lift, away.daysLeft, away.onTrack], [3, 1, false]);
  // suggestions: gym while it is due, nothing once the week is done
  assert.equal(suggestTraining('2026-10-13', src), 'lift');
  assert.equal(suggestTraining('2026-10-17', full), 'none');
});

const food = { trackFood: true };

test('day status: the session check is "week on track", not "today\'s planned session"', () => {
  const f = { weight: 73, p: 150, kcal: 1750, steps: 10000, bikeKm: 5, sleep: 7.5 };
  const onTrack = { lift: 1, goal: { lift: 3 }, onTrack: true };
  assert.equal(dayStatus(f, { kcalTarget: 1750, cfg: food, session: { kind: 'rest' }, week: onTrack }).status, 'green');
  assert.equal(dayStatus(f, { kcalTarget: 1750, cfg: food, session: { kind: 'lift' }, done: false, week: onTrack }).status, 'green'); // skipped, still fine
  assert.equal(dayStatus(f, { kcalTarget: 1750, cfg: food, week: { ...onTrack, onTrack: false } }).status, 'red');
});

test('sessionDone', () => {
  assert.equal(sessionDone('lift', '2026-10-12', { workouts: [W('2026-10-12', 'Upper A')] }), true);
  assert.equal(sessionDone('lift', '2026-10-12', { workouts: [{ started_at: '2026-10-12T10:00:00' }] }), false);
  assert.equal(sessionDone('easy', '2026-10-13'), false); // no running sessions any more
  assert.equal(sessionDone('rest', '2026-10-13'), false);
});

test('dayFacts: food comes from Fitatu, a correction by hand wins', () => {
  const foods = [{ day: '2026-10-12', kcal: 1900, p: 131.5, c: 200, f: 60, items: 9 }];
  const f = dayFacts('2026-10-12', { weights: [{ day: '2026-10-12', kg: 73 }], foods, dailies: [] });
  assert.deepEqual([f.kcal, f.p, f.c, f.f, f.foodSource, f.weight, f.logged], [1900, 131.5, 200, 60, 'fitatu', 73, true]);
  const g = dayFacts('2026-10-12', { foods, dailies: [{ day: '2026-10-12', kcal: 1800, p: 125, steps: 9000 }] });
  assert.deepEqual([g.kcal, g.p, g.c, g.foodSource, g.steps], [1800, 125, null, 'hand', 9000]);
  // a daily record without food numbers (steps, sleep) still uses Fitatu
  assert.equal(dayFacts('2026-10-12', { foods, dailies: [{ day: '2026-10-12', steps: 9000 }] }).kcal, 1900);
  assert.equal(dayFacts('2026-10-12', { foods }).logged, true); // food in Fitatu counts as a logged day
  const none = dayFacts('2026-10-13', { foods });
  assert.deepEqual([none.kcal, none.foodSource, none.logged], [null, null, false]);
  // the old in-app diary ('meal' records) never counts for the plan
  assert.equal(dayFacts('2026-10-14', { meals: [{ day: '2026-10-14', kcal: 900 }] }).kcal, null);
});

const good = { weight: 73, p: 130, kcal: 1900, steps: 10500, sleep: 7.5 };
const opt = { kcalTarget: 1900, cfg: food, session: { kind: 'lift' }, done: true };

test('green / yellow / red', () => {
  assert.equal(dayStatus(good, opt).status, 'green');
  assert.equal(dayStatus({ ...good, steps: 10000 }, opt).status, 'green');
  assert.equal(dayStatus({ ...good, steps: 8500 }, opt).status, 'yellow');
  assert.equal(dayStatus({ ...good, steps: 7999 }, opt).status, 'red');
  assert.equal(dayStatus({ ...good, steps: null, bikeKm: 15 }, opt).status, 'red'); // bike km no longer count
  assert.equal(dayStatus({ ...good, steps: 10000, sleep: 7.2 }, opt).status, 'red'); // sleep goal is 7.5 h
  assert.equal(dayStatus({ ...good, kcal: 2050 }, opt).status, 'red'); // 1,900 +- 100
  assert.equal(dayStatus({ ...good, kcal: 1750 }, opt).status, 'red');
  assert.equal(dayStatus({ ...good, kcal: 2000 }, opt).status, 'green');
  assert.equal(dayStatus({ ...good, kcal: 1800 }, opt).status, 'green');
  assert.equal(dayStatus({ ...good, p: 120 }, opt).status, 'green'); // 120 g is the minimum
  assert.equal(dayStatus({ ...good, p: 119 }, opt).status, 'red');
  assert.equal(dayStatus({ ...good, kcal: null }, opt).status, 'red'); // food not typed in
  assert.equal(dayStatus({ ...good, kcal: null }, { ...opt, isToday: true }).status, 'open');
  assert.equal(dayStatus(good, { ...opt, done: false }).status, 'red');
  assert.equal(dayStatus(good, { ...opt, session: { kind: 'rest' }, done: false }).status, 'green');
  assert.equal(dayStatus({ ...good, sleep: null }, { ...opt, isToday: true }).status, 'open');
  // a day marked "minimum" in the old plan is judged like any other
  assert.equal(dayStatus({ weight: 73, p: 125, kcal: 2400, steps: 6200, sleep: 5, minimum: true }, opt).status, 'red');
  assert.deepEqual(dayStatus(good, opt).checks.map((x) => x.key), ['weight', 'kcal', 'protein', 'steps', 'sleep', 'session']);
});

test('food not counted: calories and protein drop out of every rule', () => {
  const off = { ...opt, cfg: { trackFood: false } };
  const noFood = { ...good, p: null, kcal: null };
  assert.equal(dayStatus(noFood, off).status, 'green');
  assert.equal(dayStatus({ ...good, kcal: 3000, p: 20 }, off).status, 'green');
  assert.deepEqual(dayStatus(noFood, off).checks.map((x) => x.key), ['weight', 'steps', 'sleep', 'session']);
  assert.equal(dayStatus({ ...noFood, steps: 8500 }, off).status, 'yellow');
  assert.equal(dayStatus({ ...noFood, sleep: 6 }, off).status, 'red');
  // travel: weigh-in only, calories never judged
  const t = { weight: 70, kcal: 3000, travel: true };
  assert.equal(dayStatus(t, { kcalTarget: 1750, cfg: { trackFood: false } }).status, 'green');
  assert.ok(!dayStatus(t, { kcalTarget: 1750, cfg: { trackFood: false } }).checks.some((x) => x.key === 'kcal'));
});

test('streaks', () => {
  const okDays = new Set(['2026-10-10', '2026-10-11', '2026-10-12']);
  const ok = (d) => okDays.has(d);
  assert.equal(streak('2026-10-12', ok), 3);
  assert.equal(streak('2026-10-13', ok), 3); // today not done yet doesn't break it
  assert.equal(streak('2026-10-14', ok), 0);
});

test('checks switched on in the settings decide the day', () => {
  // older plans: trackFood and cardioWeek 0 map onto the checks
  assert.deepEqual(planChecks({}), { weight: true, kcal: true, protein: true, steps: true, sleep: true, gym: true, cardio: true });
  assert.deepEqual(planChecks({ trackFood: false, cardioWeek: 0 }), { weight: true, kcal: false, protein: false, steps: true, sleep: true, gym: true, cardio: false });
  // a saved checks map wins over the old settings
  assert.equal(planChecks({ trackFood: false, checks: { kcal: true } }).kcal, true);
  const only = (on) => ({ ...opt, cfg: { checks: Object.fromEntries(['weight', 'kcal', 'protein', 'steps', 'sleep', 'gym', 'cardio'].map((k) => [k, on.includes(k)])) } });
  // sleep off: a short night no longer turns the day red
  assert.equal(dayStatus({ ...good, sleep: 5 }, only(['weight', 'kcal', 'protein', 'steps', 'gym'])).status, 'green');
  assert.deepEqual(dayStatus(good, only(['weight', 'steps'])).checks.map((x) => x.key), ['weight', 'steps']);
  assert.equal(dayStatus({ ...good, steps: 8500 }, only(['weight', 'steps'])).status, 'yellow');
  // gym off: a week behind on the gym doesn't count
  const behind = { lift: 0, goal: { lift: 3 }, onTrack: false };
  assert.equal(dayStatus(good, { ...only(['weight', 'kcal']), week: behind }).status, 'green');
  assert.equal(dayStatus(good, { ...only(['weight', 'gym']), week: behind }).status, 'red');
  // cardio counts only when switched on
  const cardio = { done: 0, goal: 5, onTrack: false };
  assert.equal(dayStatus(good, { ...opt, cardio, cfg: { checks: { cardio: false } } }).status, 'green');
  assert.equal(dayStatus(good, { ...opt, cardio }).status, 'red');
  // nothing switched on: the day isn't judged
  assert.equal(dayStatus(good, only([])).status, 'none');
  assert.deepEqual(dayStatus(good, only([])).checks, []);
  // custom thresholds
  assert.equal(dayStatus({ ...good, steps: 7000 }, { ...opt, cfg: { steps: 7000, stepsMin: 5000 } }).status, 'green');
  assert.equal(dayStatus({ ...good, sleep: 7 }, { ...opt, cfg: { sleep: 7 } }).status, 'green');
  assert.equal(dayStatus({ ...good, kcal: 2100 }, { ...opt, cfg: { kcalBand: 200 } }).status, 'green');
});

test('travel day: only the weigh-in and calories, when switched on', () => {
  const t = { weight: 70, kcal: 2100, travel: true };
  assert.equal(dayStatus(t, { kcalTarget: 1900 }).status, 'green');
  assert.equal(dayStatus({ ...t, kcal: 2400 }, { kcalTarget: 1900 }).status, 'yellow');
  assert.equal(dayStatus({ ...t, weight: null }, { kcalTarget: 1900 }).status, 'red');
  assert.equal(dayStatus({ ...t, weight: null }, { kcalTarget: 1900, cfg: { checks: { weight: false } } }).status, 'green');
  assert.equal(dayStatus(t, { kcalTarget: 1900, cfg: { checks: { weight: false, kcal: false } } }).status, 'none');
});

test('travel days: only the weigh-in counts', () => {
  const t = { weight: 73, p: 60, kcal: null, steps: 2000, sleep: 5, travel: true };
  assert.equal(dayStatus(t, { kcalTarget: 1750, cfg: food, session: { kind: 'lift' } }).status, 'green');
  assert.equal(dayStatus({ ...t, kcal: 2000 }, { kcalTarget: 1750, cfg: food }).status, 'green'); // within ±300
  assert.equal(dayStatus({ ...t, kcal: 2200 }, { kcalTarget: 1750, cfg: food }).status, 'yellow');
  assert.equal(dayStatus({ ...t, weight: null }, { kcalTarget: 1750, cfg: food }).status, 'red');
  assert.equal(dayStatus({ ...t, weight: null }, { kcalTarget: 1750, cfg: food, isToday: true }).status, 'open');
  // no session expected; the rotation is unaffected
  assert.equal(sessionFor('2026-10-12', { dailies: [{ day: '2026-10-12', travel: true }] }).kind, 'travel');
  assert.equal(sessionFor('2026-10-14', { dailies: [{ day: '2026-10-12', travel: true }] }).letter, 'A');
});

test('handStepsPatch adds hand steps on top of the phone count', () => {
  assert.deepEqual(handStepsPatch(null, 2000), { steps: 2000, stepsExtra: 2000 });
  assert.deepEqual(handStepsPatch({ steps: 8400, stepsPhone: 8400, stepsSource: 'phone' }, 2000), { steps: 10400, stepsExtra: 2000 });
  assert.deepEqual(handStepsPatch({ steps: 10400, stepsPhone: 8400, stepsExtra: 2000, stepsSource: 'phone' }, 500), { steps: 8900, stepsExtra: 500 });
  assert.deepEqual(handStepsPatch({ steps: 10400, stepsPhone: 8400, stepsExtra: 2000, stepsSource: 'phone' }, null), { steps: 8400, stepsExtra: null });
  assert.deepEqual(handStepsPatch({ steps: 2000, stepsExtra: 2000 }, null), { steps: null, stepsExtra: null });
  // an old typed whole-day total is replaced by what is typed now
  assert.deepEqual(handStepsPatch({ steps: 9000 }, 1000), { steps: 1000, stepsExtra: 1000 });
  const f = dayFacts('2026-10-12', { dailies: [{ day: '2026-10-12', steps: 10400, stepsPhone: 8400, stepsExtra: 2000, stepsSource: 'phone' }] });
  assert.equal(f.steps, 10400);
  assert.equal(f.stepsPhone, 8400);
  assert.equal(f.stepsExtra, 2000);
});

test('cardio: ticked by hand, judged on the week like the gym', async () => {
  const { weekCardio } = await import('../docs/cut-day.js');
  const tick = (...days) => days.map((day) => ({ day, cardio: true }));
  // Mon 16 – Sun 22 Nov 2026, goal 5
  assert.deepEqual(weekCardio('2026-11-16', { dailies: [] }), { done: 0, goal: 5, left: 5, daysLeft: 6, onTrack: true, complete: false });
  assert.equal(weekCardio('2026-11-17', { dailies: [] }).onTrack, true);  // 5 to go, Wed–Sun left
  assert.equal(weekCardio('2026-11-18', { dailies: [] }).onTrack, false); // 5 to go, only Thu–Sun left
  assert.equal(weekCardio('2026-11-18', { dailies: tick('2026-11-16') }).onTrack, true);
  assert.equal(weekCardio('2026-11-22', { dailies: tick('2026-11-16', '2026-11-17', '2026-11-18', '2026-11-20', '2026-11-22') }).complete, true);
  assert.equal(weekCardio('2026-11-22', { dailies: [{ day: '2026-11-22', cardio: false }] }).done, 0); // "not done" is not a tick
  // last week's ticks don't count; travel days aren't days left
  assert.equal(weekCardio('2026-11-16', { dailies: tick('2026-11-15') }).done, 0);
  assert.equal(weekCardio('2026-11-16', { dailies: [{ day: '2026-11-21', travel: true }] }).daysLeft, 5);
  assert.equal(weekCardio('2026-11-16', { dailies: [], goal: 2 }).goal, 2);
  // in the day status: off track for cardio makes the day red, no goal leaves the check out
  const day = { weight: 73, p: 130, kcal: 1900, steps: 10500, sleep: 7.5 };
  const o = { kcalTarget: 1900, cfg: { trackFood: true }, session: { kind: 'rest' } };
  assert.equal(dayStatus(day, { ...o, cardio: { done: 1, goal: 5, onTrack: true } }).status, 'green');
  assert.equal(dayStatus(day, { ...o, cardio: { done: 0, goal: 5, onTrack: false } }).status, 'red');
  assert.ok(!dayStatus(day, { ...o, cardio: { done: 0, goal: 0, onTrack: true } }).checks.some((x) => x.key === 'cardio'));
  assert.equal(dayFacts('2026-11-16', { dailies: tick('2026-11-16') }).logged, true);
});
