import type { AiSuggestion, CriterionResult, ExtractedAnswer } from '@gradewise/shared';
import type { IQuestion } from '../models';
import { matchQuote } from './text';

/**
 * Stage 4a — multiple-choice grading by answer-key match.
 *
 * An MCQ has one right answer, so no language model is needed: the option the student wrote is read
 * from the transcription and compared with the teacher's `correctOption`. This is exact, instant,
 * free, fully explainable and gives identical marks every time. When no single option can be read
 * (nothing written, two options, an unreadable letter) no marks are suggested and the answer goes to
 * the teacher (MCQ_ANSWER_UNCLEAR), so a reading failure is never scored as a wrong answer.
 */

export const MCQ_PROMPT_VERSION = 'mcq-v1';

/** "b" → "B", "(b)" → "B", "Option B" → "B", " true " → "TRUE". */
export function normalizeOption(raw: string): string {
  const s = raw.trim().replace(/^(?:option|opt\.?|ans(?:wer)?\.?)\s*[:.-]?\s*/i, '');
  const letter = s.match(/^\(?\s*([a-h])\s*\)?\s*[.:)]?$/i);
  if (letter) return letter[1]!.toUpperCase();
  return s.replace(/\s+/g, ' ').toUpperCase();
}

const WORD_OPTIONS = new Set(['TRUE', 'FALSE', 'YES', 'NO']);

export interface ChosenOption {
  /** The single option read, or null when none or several were found. */
  option: string | null;
  /** Every distinct option found (for the explanation when it is ambiguous). */
  found: string[];
  /** The exact text that was read as the option (a substring of the answer). */
  quote: string;
}

/**
 * Read the option a student chose from the transcription of their MCQ answer. Handles "D", "(b)", "b)",
 * "Ans: C", "Option B", "B. Random Forest" and True/False answers. A lowercase letter counts only when
 * it is the whole answer or is bracketed, so the article "a" in a sentence is not read as option A.
 */
export function readChosenOption(text: string, correctOption = ''): ChosenOption {
  const cleaned = text
    .replace(/\[illegible\]/gi, ' ')
    .replace(/^\s*(?:q(?:uestion)?\s*)?\d{1,3}\s*[.:)\]-]+\s*/i, '') // a question number the reader kept
    .replace(/^\s*(?:ans(?:wer)?|option|opt)\.?\s*[:.-]?\s*/i, '')
    .trim();
  if (!cleaned) return { option: null, found: [], quote: '' };

  // The whole answer is one option: "D", "d", "(b)", "c)", "B.".
  const whole = cleaned.match(/^\(?\s*([a-hA-H])\s*\)?\s*[.:)]?$/);
  if (whole) return { option: whole[1]!.toUpperCase(), found: [whole[1]!.toUpperCase()], quote: cleaned };

  const wantWord = WORD_OPTIONS.has(normalizeOption(correctOption));
  const word = cleaned.toUpperCase().match(/^(TRUE|FALSE|YES|NO)\b/);
  if (wantWord && word) return { option: word[1]!, found: [word[1]!], quote: cleaned.slice(0, word[1]!.length) };

  const found = new Map<string, string>();
  // "(b)", "b)", "[c]" — bracketed letters of either case.
  for (const m of cleaned.matchAll(/(?:^|[\s,;])(\(?\s*([a-hA-H])\s*\))(?=$|[\s.,;:-])/g)) found.set(m[2]!.toUpperCase(), m[1]!);
  // A capital letter standing alone: "B", "B." or "B - Random Forest".
  for (const m of cleaned.matchAll(/(?:^|[\s,;(])([A-H])(?=$|[\s.,;:)-])/g)) if (!found.has(m[1]!)) found.set(m[1]!, m[1]!);
  const options = [...found.keys()].sort();
  if (options.length === 1) return { option: options[0]!, found: options, quote: found.get(options[0]!)! };
  return { option: null, found: options, quote: '' };
}

export interface McqGrade {
  ai: AiSuggestion;
  /** Set when no single option could be read: the text that was read instead. */
  unclear: string | null;
}

/** Grade one MCQ answer against the answer key. Never calls a model. */
export function gradeMcq(question: Pick<IQuestion, 'criteria' | 'maxMarks' | 'correctOption'>, answer: ExtractedAnswer, isMock: boolean): McqGrade {
  const key = normalizeOption(question.correctOption);
  const base = {
    provider: 'rules',
    model: 'answer-key-match',
    promptVersion: MCQ_PROMPT_VERSION,
    isMock,
    selfReportedConfidence: null,
    runs: [],
    memory: null,
    generatedAt: new Date().toISOString(),
  };
  const chosen = readChosenOption(answer.text, key);
  if (!chosen.option) {
    const read = answer.text.trim().slice(0, 60);
    return {
      unclear: read,
      ai: {
        ...base,
        status: 'failed',
        suggestedMarks: null,
        criteria: [],
        summary: '',
        runMarks: [],
        error:
          chosen.found.length > 1
            ? `More than one option was read (${chosen.found.join(', ')}). Check the scan and enter the marks.`
            : `No option letter could be read from "${read}". Check the scan and enter the marks.`,
      },
    };
  }
  const correct = chosen.option === key;
  // The quote is the exact text the option was read from, so it is checked by containment
  // (fuzzy quote matching is meant for longer quotes and rejects a single letter).
  const inAnswer = answer.text.includes(chosen.quote);
  const evidence = [{ quote: chosen.quote, verified: inAnswer, similarity: inAnswer ? 1 : matchQuote(chosen.quote, answer.text).similarity }];
  const criteria: CriterionResult[] = question.criteria.map((c) => ({
    criterionId: String(c._id),
    maxMarks: c.marks,
    awardedMarks: correct ? c.marks : 0,
    verdict: correct ? 'met' : 'not_met',
    explanation: correct
      ? `The student chose ${chosen.option}, which matches the answer key.`
      : `The student chose ${chosen.option}; the answer key is ${key}.`,
    evidence,
  }));
  const marks = correct ? question.maxMarks : 0;
  return {
    unclear: null,
    ai: {
      ...base,
      status: 'ok',
      suggestedMarks: marks,
      criteria,
      summary: correct ? `Chose ${chosen.option}: correct.` : `Chose ${chosen.option}; correct option is ${key}.`,
      runMarks: [marks],
      error: null,
    },
  };
}
