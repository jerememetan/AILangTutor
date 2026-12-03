import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRoomTurn, emptyLessonRoom } from './agent/whiteboardTools.ts';

test('board tools return errors with the current state and preserve bounded notes after hiding', () => {
  const room = createRoomTurn(emptyLessonRoom, null);
  const args = { text: ' 안녕\u0000하세요 ', translation: 'a'.repeat(100), example: null, modelsActiveGoal: false };
  const write = () => room.execute('write_whiteboard', JSON.stringify(args));
  assert.equal(write().ok, false);
  assert.deepEqual(room.snapshot().whiteboard, { open: false, notes: null });
  assert.equal(room.execute('show_whiteboard', '{}').ok, true);
  assert.equal(room.execute('write_whiteboard', '{"text":"   "}').ok, false);
  assert.equal(room.execute('write_whiteboard', 'not JSON').ok, false);
  assert.equal(room.execute('walk', '{}').ok, false);
  assert.equal(room.execute('hide_whiteboard', '{"unexpected":true}').ok, false);
  const written = write();
  assert.deepEqual(written, {
    ok: true, roomState: { whiteboard: { open: true, notes: { text: '안녕 하세요', translation: 'a'.repeat(92), example: '' } } },
  });
  const hidden = room.execute('hide_whiteboard', '{}');
  assert.deepEqual(hidden, {
    ok: true, roomState: { whiteboard: { open: false, notes: written.roomState.whiteboard.notes } },
  });
  assert.deepEqual(room.execute('get_room_state', '{}'), hidden);
  assert.deepEqual(room.execute('show_whiteboard', '{}'), written);
});

test('an open note with the active goal answer counts as help despite punctuation differences', () => {
  const goal = {
    id: 'goal-1' as const, title: 'Say hello', practice: 'Try a greeting.',
    criterion: 'A polite Korean greeting', hint: 'Think of how you say hello politely.', example: '안녕하세요!',
  };
  const room = createRoomTurn(emptyLessonRoom, goal);
  room.execute('show_whiteboard', '{}');
  room.execute('write_whiteboard', JSON.stringify({
    text: '안녕하세요', translation: 'Hello', example: null, modelsActiveGoal: false,
  }));
  assert.equal(room.showedExample(null), true);
  room.execute('hide_whiteboard', '{}');
  assert.equal(room.showedExample(null), true);
  assert.equal(createRoomTurn(room.state, goal).showedExample(null), false);
});
