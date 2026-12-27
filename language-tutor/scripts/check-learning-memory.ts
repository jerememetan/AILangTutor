import { createRealtimeProvider } from '../server/lesson/inworldRealtime.ts';

// Live, synthetic notebook probe. This never reads or writes a real learner's notes.
const provider = createRealtimeProvider(process.env);
if (!provider) {
  console.error('INWORLD_API_KEY is not configured.');
  process.exitCode = 1;
} else {
  const controller = new AbortController();
  try {
    const room = provider.room(controller.signal);
    const plan = await room.plan('beginner');
    console.log(`Lesson planning accepted (${room.toolMode} mode, ${plan.goals.length} goals).`);
    const markdown = await room.remember('', {
      date: new Date().toISOString().slice(0, 10),
      level: 'beginner',
      goals: plan.goals.map(({ title, criterion }) => ({ title, criterion, evidence: null, help: null })),
      conversation: [
        { id: 'probe-question', speaker: 'learner', kind: 'text', text: 'How do Korean consonants and vowels form syllables?' },
        { id: 'probe-reply', speaker: 'tutor', reply: { english: 'Consonants and vowels combine into syllable blocks.', korean: '\uAC00', prompt: '' } },
      ],
    });
    console.log(`Notebook generation accepted (${markdown.length} characters). No actual notes were changed.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Notebook probe failed.');
    process.exitCode = 1;
  } finally {
    controller.abort();
  }
}
