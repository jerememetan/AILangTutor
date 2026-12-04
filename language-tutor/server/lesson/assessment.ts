import type { Assessment } from './session.ts';

const normalize = (text: string) => text.normalize('NFC').trim().replace(/\s+/gu, ' ');

export function groundedKoreanQuote(transcript: string, evidence: string | null): string | null {
  const quote = normalize(evidence ?? '');
  return /\p{Script=Hangul}/u.test(quote) && normalize(transcript).includes(quote) ? quote : null;
}

export const assessmentSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    verdict: { type: 'string', enum: ['demonstrated', 'retry', 'side-question', 'discussion', 'resume', 'unclear'] },
    evidence: { type: ['string', 'null'] },
    english: { type: 'string' },
    korean: { type: ['string', 'null'] },
    gaveExample: { type: 'boolean' },
  },
  required: ['verdict', 'evidence', 'english', 'korean', 'gaveExample'],
};

export function readAssessment(output: string): Assessment {
  const result = JSON.parse(output);
  if (
    !assessmentSchema.properties.verdict.enum.includes(result?.verdict) ||
    typeof result.english !== 'string' || !result.english.trim() || result.english.length > 420 ||
    (result.korean !== null && (typeof result.korean !== 'string' || result.korean.length > 160)) ||
    (result.evidence !== null && (typeof result.evidence !== 'string' || result.evidence.length > 200)) ||
    typeof result.gaveExample !== 'boolean'
  ) throw new Error('Assessment format invalid');
  return result as Assessment;
}
