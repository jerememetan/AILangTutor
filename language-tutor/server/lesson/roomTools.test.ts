import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractAvatarStageDirections, promisesImmediateAvatarAction, requestedWaveOrClap } from './agent/avatarTools.ts';
import { createRoomTurn, emptyLessonRoom, handleWhiteboardCommand, requestsWhiteboardNotes } from './agent/whiteboardTools.ts';

test('recognizes a direct wave or clap request with modifiers', () => {
  assert.equal(requestedWaveOrClap('Can you do a cheerful wave?'), 'wave');
  assert.equal(requestedWaveOrClap('Hey, could you wave at me, please?'), 'wave');
  assert.equal(requestedWaveOrClap('Can you please clap your hands?'), 'clap');
  assert.equal(requestedWaveOrClap('Could you give me a few claps?'), 'clap');
  for (const transcript of [
    'Can you clap when I get it right?',
    'Next time, can you wave?',
    'Can you do a clap and wave?',
    'Can you not clap?',
    'Can you give me a sentence with wave?',
    'How do you say “cheerful wave” in Korean?',
  ]) assert.equal(requestedWaveOrClap(transcript), undefined, transcript);
});

test('checks for an immediate avatar promise without treating a future gesture as missing', () => {
  for (const reply of [
    'I’ll clap when you do well.',
    'Next time, I’ll clap and wave.',
    'If you get the next one right, I’ll clap.',
    'I’ll clap once you finish the phrase.',
  ]) assert.equal(promisesImmediateAvatarAction(reply), false, reply);

  for (const reply of [
    'I’ll clap once for that.',
    'Sure, I’ll try a backflip!',
    'You did well. I’ll clap now.',
  ]) assert.equal(promisesImmediateAvatarAction(reply), true, reply);
});

test('takes avatar directions out of speech and preserves ordinary formatting', () => {
  assert.deepEqual(extractAvatarStageDirections('Nice work! *claps*.'), {
    action: 'clap', english: 'Nice work!',
  });
  assert.deepEqual(extractAvatarStageDirections('**Waves** Hi! (claps)'), {
    action: 'wave', english: 'Hi!',
  });
  assert.equal(extractAvatarStageDirections('In English, “*claps*” describes an action.'), undefined);
  assert.equal(extractAvatarStageDirections('Remember that *wave* can also be a noun.'), undefined);
  assert.equal(extractAvatarStageDirections('I’ll clap when you do well.'), undefined);
});

test('handles a short whiteboard command and leaves other speech to the tutor', () => {
  const room = createRoomTurn(emptyLessonRoom, null);
  for (const transcript of ["Don't open the whiteboard", 'How do you say whiteboard in Korean?', 'Open the board and write a greeting']) {
    assert.equal(handleWhiteboardCommand(transcript, room), null);
    assert.equal(room.snapshot().whiteboard.open, false);
  }
  assert.ok(handleWhiteboardCommand('Whiteboard.', room));
  assert.equal(room.snapshot().whiteboard.open, true);
});

test('board tools validate Markdown and preserve its formatting after hiding', () => {
  const room = createRoomTurn(emptyLessonRoom, null);
  const markdown = '## Greeting\n\n| Korean | Meaning |\n| --- | --- |\n| 안녕하세요 | Hello |';
  const args = { markdown: markdown.replace(/\n/g, '\r\n'), modelsActiveGoal: false };
  const write = () => room.execute('write_whiteboard', JSON.stringify(args));
  assert.equal(room.execute('write_whiteboard', JSON.stringify({ ...args, markdown: '  \n\t' })).ok, false);
  assert.equal(room.wroteNotes, false);
  assert.deepEqual(room.snapshot().whiteboard, { open: false, notes: null });
  assert.equal(room.execute('write_whiteboard', 'not JSON').ok, false);
  assert.equal(room.execute('walk', '{}').ok, false);
  assert.equal(room.execute('hide_whiteboard', '{"unexpected":true}').ok, false);
  const written = write();
  assert.equal(room.wroteNotes, true);
  assert.deepEqual(written, {
    ok: true, roomState: { whiteboard: { open: true, notes: { markdown } } },
  });
  assert.equal(room.execute('write_whiteboard', JSON.stringify({ ...args, markdown: 'a'.repeat(2_001) })).ok, false);
  assert.deepEqual(room.snapshot(), written.roomState);
  const hidden = room.execute('hide_whiteboard', '{}');
  assert.deepEqual(hidden, {
    ok: true, roomState: { whiteboard: { open: false, notes: written.roomState.whiteboard.notes } },
  });
  assert.deepEqual(room.execute('get_room_state', '{}'), hidden);
  assert.deepEqual(room.execute('show_whiteboard', '{}'), written);
});

test('recognizes a request for notes and acceptance of an offer to write', () => {
  const offer = 'I can put a simple greeting on the whiteboard if you like.';
  assert.equal(requestsWhiteboardNotes('Can you write something on the whiteboard please?', ''), true);
  assert.equal(requestsWhiteboardNotes('Open the whiteboard and write a note.', ''), true);
  assert.equal(requestsWhiteboardNotes('Sure, do that please.', offer), true);
  assert.equal(requestsWhiteboardNotes('Sure, do that please.', 'Say hello aloud.'), false);
  assert.equal(requestsWhiteboardNotes('Please open the whiteboard.', offer), false);
  assert.equal(requestsWhiteboardNotes("Don't write the answer on the whiteboard.", offer), false);
  assert.equal(requestsWhiteboardNotes('How do you say "write it on the whiteboard" in Korean?', ''), false);
});

test('an open note with the active goal answer counts as help despite punctuation differences', () => {
  const goal = {
    id: 'goal-1' as const, title: 'Say hello', practice: 'Try a greeting.',
    criterion: 'A polite Korean greeting', hint: 'Think of how you say hello politely.', example: '안녕하세요!',
  };
  const room = createRoomTurn(emptyLessonRoom, goal);
  room.execute('show_whiteboard', '{}');
  room.execute('write_whiteboard', JSON.stringify({
    markdown: '## Polite greeting\n\n**안녕하세요** means hello.', modelsActiveGoal: false,
  }));
  assert.equal(room.showedExample(null), true);
  const nextTurn = createRoomTurn(room.state, goal);
  nextTurn.execute('hide_whiteboard', '{}');
  assert.equal(nextTurn.showedExample(null), true);
  assert.equal(createRoomTurn(nextTurn.state, goal).showedExample(null), false);
});
