import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

let factory;
vm.runInNewContext(fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8'), {
  window: { __ModuleLoader__: { load(module) { factory = module.factory; } } },
});
let createController;
const requireForTest = name => {
  if (name === 'react') return { createElement() {} };
  throw new Error(`unexpected require: ${name}`);
};
requireForTest.__skillCatalogTest = create => { createController = create; };
factory(requireForTest);

function editor(initial = '') {
  const input = { draft: initial, draftRev: 1, claim: null };
  const calls = [];
  let fail = false;
  return {
    input, calls,
    actions: {
      captureInsertion: () => ({ start: input.draft.length, end: input.draft.length, draftRev: input.draftRev }),
      insertText: (text, span) => {
        calls.push({ text, ...span });
        if (fail || span.draftRev !== input.draftRev) return false;
        input.draft = input.draft.slice(0, span.start) + text + input.draft.slice(span.end);
        input.draftRev += 1;
        return true;
      },
    },
    change(text) { input.draft = text; input.draftRev++; },
    fail(value = true) { fail = value; },
  };
}

test('UI subscribes to the current Session input and offers guarded per-item cancellation', () => {
  const code = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  assert.match(code, /function Trigger\(\{ sessionId, inputActions, useInput \}\)/);
  assert.match(code, /useInput\(snapshot => snapshot\)/);
  assert.match(code, /draftSkills\.add\(activeSession\.sessionId, skill\.name, input, inputActions\)/);
  assert.match(code, /draftSkills\.remove\(activeSession\.sessionId, name, activeSession\.input, activeSession\.inputActions\)/);
  assert.match(code, /selectedSkills\.map\(name =>/);
  assert.doesNotMatch(code, /lastInsertion/);
});

test('factory exposes the same controller used by the browser UI to an injected test hook', () => {
  assert.equal(typeof createController, 'function');
});

test('two different skills append to one draft and individual cancellation preserves body and the other skill', () => {
  const controller = createController();
  const e = editor('write the report');
  assert.equal(controller.add('one', 'agent-experience', e.input, e.actions), 'added');
  assert.equal(controller.add('one', 'systematic-debugging', e.input, e.actions), 'added');
  assert.equal(e.input.draft, '/systematic-debugging /agent-experience write the report');
  assert.deepEqual(Array.from(controller.selected('one', e.input, e.actions)), ['systematic-debugging', 'agent-experience']);
  assert.equal(controller.remove('one', 'agent-experience', e.input, e.actions), 'removed');
  assert.equal(e.input.draft, '/systematic-debugging write the report');
  assert.deepEqual(Array.from(controller.selected('one', e.input, e.actions)), ['systematic-debugging']);
});

test('cancel the final managed token without touching a reference chip or adjacent text', () => {
  const controller = createController();
  // The visible clipboard projection expands the chip; detect spans count it as one unit.
  const chip = '@long-file-reference';
  let detectText = '\uFFFC draft body';
  const input = { draft: chip + ' draft body', draftRev: 1, claim: null };
  const calls = [];
  const actions = {
    captureInsertion: () => ({ start: detectText.length, end: detectText.length, draftRev: input.draftRev }),
    insertText: (text, span) => {
      calls.push({ text, ...span });
      if (span.draftRev !== input.draftRev) return false;
      detectText = detectText.slice(0, span.start) + text + detectText.slice(span.end);
      input.draft = detectText.replace('\uFFFC', chip);
      input.draftRev++;
      return true;
    },
  };
  assert.equal(controller.add('one', 'agent-experience', input, actions), 'added');
  assert.equal(controller.remove('one', 'agent-experience', input, actions), 'removed');
  assert.equal(detectText, '\uFFFC draft body');
  assert.equal(input.draft, chip + ' draft body');
  assert.equal(calls.at(-1).start, 0);
  assert.equal(calls.at(-1).end, '/agent-experience '.length);
  assert.deepEqual(Array.from(controller.selected('one', input, actions)), []);
});

test('same skill cannot be inserted twice and input failure does not change record', () => {
  const controller = createController();
  const e = editor('body');
  assert.equal(controller.add('one', 'first-skill', e.input, e.actions), 'added');
  assert.equal(controller.add('one', 'first-skill', e.input, e.actions), 'duplicate');
  assert.equal(e.calls.length, 1);
  e.fail();
  assert.equal(controller.add('one', 'second-skill', e.input, e.actions), 'changed');
  assert.deepEqual(Array.from(controller.selected('one', e.input, e.actions)), ['first-skill']);
});

test('external edits, claimed commands and stale revisions never delete user text', () => {
  const controller = createController();
  const e = editor('body');
  controller.add('one', 'first-skill', e.input, e.actions);
  const count = e.calls.length;
  e.change('/first-skill edited body');
  assert.deepEqual(Array.from(controller.selected('one', e.input, e.actions)), []);
  assert.equal(controller.remove('one', 'first-skill', e.input, e.actions), 'unsafe');
  assert.equal(e.calls.length, count);
  assert.equal(controller.add('one', 'next-skill', e.input, e.actions), 'added');
  e.input.claim = { name: 'next-skill' };
  const beforeClaim = e.calls.length;
  assert.equal(controller.remove('one', 'next-skill', e.input, e.actions), 'unsafe');
  assert.equal(e.calls.length, beforeClaim);
});

test('immutable input snapshots reject rapid second clicks until React receives the new draft', () => {
  const controller = createController();
  let current = { draft: 'body', draftRev: 1, claim: null };
  const actions = {
    captureInsertion: () => ({ start: current.draft.length, end: current.draft.length, draftRev: current.draftRev }),
    insertText: (text, span) => {
      if (span.draftRev !== current.draftRev) return false;
      current = { ...current, draft: current.draft.slice(0, span.start) + text + current.draft.slice(span.end), draftRev: current.draftRev + 1 };
      return true;
    },
  };
  const firstRender = current;
  assert.equal(controller.add('one', 'first-skill', firstRender, actions), 'added');
  assert.equal(controller.add('one', 'second-skill', firstRender, actions), 'changed');
  assert.equal(current.draft, '/first-skill body');
  assert.equal(controller.add('one', 'second-skill', current, actions), 'added');
  assert.equal(current.draft, '/second-skill /first-skill body');
  assert.deepEqual(Array.from(controller.selected('one', current, actions)), ['second-skill', 'first-skill']);
});

test('stale input snapshots and refused cancellation do not mutate draft or the managed list', () => {
  const controller = createController();
  const e = editor('body');
  controller.add('one', 'first-skill', e.input, e.actions);
  const stale = { ...e.input, draftRev: e.input.draftRev - 1 };
  assert.equal(controller.add('one', 'second-skill', stale, e.actions), 'changed');
  assert.equal(controller.remove('one', 'first-skill', stale, e.actions), 'unsafe');
  e.fail();
  assert.equal(controller.remove('one', 'first-skill', e.input, e.actions), 'changed');
  assert.equal(e.input.draft, '/first-skill body');
  assert.deepEqual(Array.from(controller.selected('one', e.input, e.actions)), ['first-skill']);
});

test('rebound editor with reused session id, revision and matching text never inherits old ownership', () => {
  const controller = createController();
  const oldEditor = editor('body');
  controller.add('same', 'first-skill', oldEditor.input, oldEditor.actions);
  const replacement = editor('/first-skill body');
  replacement.input.draftRev = oldEditor.input.draftRev;
  const count = replacement.calls.length;
  assert.deepEqual(Array.from(controller.selected('same', replacement.input, replacement.actions)), []);
  assert.equal(controller.remove('same', 'first-skill', replacement.input, replacement.actions), 'unsafe');
  assert.equal(replacement.calls.length, count);
  controller.reconcile('same', replacement.input, replacement.actions);
  assert.equal(controller.add('same', 'second-skill', replacement.input, replacement.actions), 'added');
  assert.deepEqual(Array.from(controller.selected('same', replacement.input, replacement.actions)), ['second-skill']);
});

test('accepted send or manual clearing discards only matching old session records', () => {
  const controller = createController();
  const a = editor('first'), b = editor('second');
  controller.add('a', 'a-skill', a.input, a.actions);
  controller.add('b', 'b-skill', b.input, b.actions);
  a.change('');
  controller.reconcile('a', a.input, a.actions);
  assert.deepEqual(Array.from(controller.selected('a', a.input, a.actions)), []);
  assert.deepEqual(Array.from(controller.selected('b', b.input, b.actions)), ['b-skill']);
  assert.equal(controller.remove('a', 'a-skill', a.input, a.actions), 'unsafe');
});

test('sending clears managed state; sessions are isolated', () => {
  const controller = createController();
  const a = editor('one'), b = editor('two');
  controller.add('a', 'a-skill', a.input, a.actions);
  controller.add('b', 'b-skill', b.input, b.actions);
  controller.clear('a');
  a.change('');
  assert.deepEqual(Array.from(controller.selected('a', a.input, a.actions)), []);
  assert.deepEqual(Array.from(controller.selected('b', b.input, b.actions)), ['b-skill']);
  assert.equal(controller.remove('a', 'a-skill', a.input, a.actions), 'unsafe');
  assert.equal(a.input.draft, '');
});
