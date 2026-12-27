import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nightOf, parseChoice, weatherOn } from './weather.ts';

test('the person\'s choice wins; anything else stored means auto', () => {
  const day = new Date(2026, 11, 1, 22, 0);
  assert.equal(weatherOn(day, 'rain'), 'rain');
  assert.equal(weatherOn(day, 'clear'), 'clear');
  assert.equal(parseChoice('rain'), 'rain');
  assert.equal(parseChoice('snow'), 'auto');
  assert.equal(parseChoice(null), 'auto');
});

test('one night is one weather: the evening and the small hours after it agree', () => {
  const evening = new Date(2026, 11, 1, 19, 30);
  const smallHours = new Date(2026, 11, 2, 3, 0);
  const nextEvening = new Date(2026, 11, 2, 19, 30);
  assert.equal(nightOf(evening), nightOf(smallHours));
  assert.equal(nightOf(nextEvening), nightOf(evening) + 1);
  assert.equal(weatherOn(evening, 'auto'), weatherOn(smallHours, 'auto'));
});

test('it rains on some nights, not on most and not on none', () => {
  let wet = 0;
  for (let d = 0; d < 400; d++) if (weatherOn(new Date(2026, 0, 1 + d, 21, 0), 'auto') === 'rain') wet++;
  assert.ok(wet > 60 && wet < 140, 'about one night in four, got ' + wet + ' of 400');
});
