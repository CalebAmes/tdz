import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionDisplay } from '../lib/sessionState.ts';
import { ARRIVAL_MS, endingLook, lookOf, worthWipe } from './sessionLook.ts';

const display = (over: Partial<SessionDisplay>): SessionDisplay => ({ state: 'idle', alive: true, ending: null, quietMs: 0, label: '', detail: '', ...over });

test('each state has its own sprite animation', () => {
  assert.equal(lookOf(display({ state: 'starting' })).sprite, 'starting');
  assert.equal(lookOf(display({ state: 'busy' })).sprite, 'working');
  assert.equal(lookOf(display({ state: 'idle' })).sprite, 'idle');
  assert.equal(lookOf(display({ state: 'needs-you' })).sprite, 'waiting');
  assert.equal(lookOf(display({ state: 'your-turn' })).sprite, 'done');
  assert.equal(lookOf(display({ state: 'lost', alive: false })).sprite, 'dead');
});

test('a finished session rests, a failed one is dead', () => {
  assert.deepEqual(lookOf(display({ state: 'dead', alive: false, ending: 'done' })), { tone: 'done', light: 'offline', sprite: 'done' });
  assert.deepEqual(lookOf(display({ state: 'dead', alive: false, ending: 'failed' })), { tone: 'dead', light: 'dead', sprite: 'dead' });
});

test('a session the person stopped looks like one that finished, not like a crash', () => {
  assert.deepEqual(endingLook('stopped'), endingLook('done'));
  assert.notEqual(endingLook('stopped').tone, 'dead');
});

test('a killed session keeps the grey card but shows that it did not go quietly', () => {
  assert.deepEqual(endingLook('killed'), { tone: 'done', light: 'dead', sprite: 'dead' });
});

test('a session just created plays its arrival, but keeps the colours of what it is doing', () => {
  assert.deepEqual(lookOf(display({ state: 'busy' }), 400), { tone: 'busy', light: 'busy', sprite: 'starting' });
  assert.equal(lookOf(display({ state: 'busy' }), ARRIVAL_MS).sprite, 'working');
});

test('a session that ended at once does not arrive', () => {
  assert.equal(lookOf(display({ state: 'dead', alive: false, ending: 'done' }), 400).sprite, 'done');
});

test('what the agent says is drawn stronger than what the silence suggests', () => {
  assert.deepEqual(lookOf(display({ state: 'needs-you' })), { tone: 'needs', light: 'waiting', sprite: 'waiting' });
  assert.deepEqual(lookOf(display({ state: 'your-turn' })), { tone: 'turn', light: 'turn', sprite: 'done' });
  // the guess: no waiting animation, an outlined light
  assert.deepEqual(lookOf(display({ state: 'waiting' })), { tone: 'waiting', light: 'quiet', sprite: 'idle' });
});

test('a wipe marks what needs the eye, not the flicker between busy and idle', () => {
  assert.equal(worthWipe('busy', 'idle'), false);
  assert.equal(worthWipe('idle', 'busy'), false);
  assert.equal(worthWipe('starting', 'busy'), false);
  assert.equal(worthWipe('idle', 'needs'), true);
  assert.equal(worthWipe('busy', 'turn'), true);
  assert.equal(worthWipe('needs', 'busy'), true, 'answered: it moves again');
  assert.equal(worthWipe('idle', 'waiting'), false, 'a guess is not worth a wipe');
  assert.equal(worthWipe('waiting', 'busy'), false);
  assert.equal(worthWipe('busy', 'dead'), true);
  assert.equal(worthWipe('idle', 'done'), true);
  assert.equal(worthWipe('busy', 'stale'), false);
});

test('a session detached from tmux is drawn standing by, not ended', () => {
  const look = lookOf(display({ state: 'detached', alive: false }));
  assert.deepEqual(look, { tone: 'detached', light: 'idle', sprite: 'idle' });
  assert.notDeepEqual(look, endingLook('done'));
  assert.notDeepEqual(look, endingLook('failed'));
  // the person did it (or nothing is lost): no wipe across the card
  assert.equal(worthWipe('busy', 'detached'), false);
  // a detached one is not live: however young, its character does not play the arrival
  assert.equal(lookOf(display({ state: 'detached', alive: false }), 400).sprite, 'idle');
});
