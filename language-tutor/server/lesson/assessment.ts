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

export class AssessmentFormatError extends Error {}

export function readAssessment(output: string): Assessment {
  const result = JSON.parse(output);
  if (!assessmentSchema.properties.verdict.enum.includes(result?.verdict)) throw new AssessmentFormatError('Invalid or missing verdict.');
  if (typeof result.english !== 'string' || !result.english.trim() || result.english.length > 420) throw new AssessmentFormatError('english must be non-empty text of at most 420 characters.');
  if (result.korean !== null && (typeof result.korean !== 'string' || result.korean.length > 160)) throw new AssessmentFormatError('korean must be null or text of at most 160 characters.');
  if (result.evidence !== null && (typeof result.evidence !== 'string' || result.evidence.length > 200)) throw new AssessmentFormatError('evidence must be null or text of at most 200 characters.');
  if (typeof result.gaveExample !== 'boolean') throw new AssessmentFormatError('gaveExample must be a boolean.');
  return result as Assessment;
}
