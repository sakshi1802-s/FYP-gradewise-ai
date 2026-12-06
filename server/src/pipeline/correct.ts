import type { AiSuggestion, ExtractedAnswer, Extraction } from '@gradewise/shared';
import { getAiProvider } from '../ai';
import type { AiProvider } from '../ai/types';
import { config } from '../config';
import type { SessionUser } from '../http/errors';
import { logger } from '../logger';
import type { AssessmentDoc, EvaluationDoc, IQuestion, SubmissionDoc } from '../models';
import { memoryContexts } from '../memory';
import { GRADING_PROMPT_VERSION, gradeAnswers } from './grade';
import { routeReview } from './routing';

const ILLEGIBLE = /\[illegible\]/gi;

/**
 * The answer as the teacher typed it. The recogniser's reading is kept in `corrected.machineText`
 * (the first reading, if the teacher corrects more than once), and the scan, pages and line boxes are
 * kept so the teacher can still trace the answer back to the paper.
 */
export function teacherAnswer(previous: ExtractedAnswer, text: string, actor: SessionUser, at = new Date()): ExtractedAnswer {
  const illegibleSpans = (text.match(ILLEGIBLE) ?? []).length;
  const machineText = previous.corrected ? previous.corrected.machineText : previous.found ? previous.text : '';
  return {
    ...previous,
    found: true,
    text,
    legibility: illegibleSpans > 0 ? 'partly_legible' : 'clear',
    illegibleSpans,
    // The teacher has said which question this text answers.
    labelMatch: 'explicit',
    located: null,
    notRead: null,
    readAgreement: null,
    secondReadText: null,
    recognition: { engine: 'teacher', model: 'teacher', meanConfidence: null, minConfidence: null, lowConfidenceLines: 0, calibrated: false },
    corrected: { machineText, by: String(actor.id), byName: actor.name, at: at.toISOString() },
  };
}

/**
 * Replace one answer's transcription with the teacher's text and ask the AI to suggest marks again.
 * Only the one question is re-graded. When the AI cannot grade it now (rate limit, outage), the old
 * suggestion is still replaced — it was based on text the teacher has just said is wrong — by a failed
 * one that requires review.
 */
export async function correctAnswerText(args: {
  submission: SubmissionDoc;
  assessment: AssessmentDoc;
  evaluation: EvaluationDoc;
  question: IQuestion;
  text: string;
  actor: SessionUser;
  provider?: AiProvider;
}): Promise<{ before: ExtractedAnswer; after: ExtractedAnswer }> {
  const { submission, assessment, evaluation, question, text, actor } = args;
  const provider = args.provider ?? getAiProvider();
  const extraction = submission.extraction as Extraction;
  const index = extraction.answers.findIndex((a) => a.questionId === String(question._id));
  if (index < 0) throw new Error('The stored reading of this paper has no entry for this question');
  const before = extraction.answers[index]!;
  const after = teacherAnswer(before, text, actor);

  submission.extraction = { ...extraction, answers: extraction.answers.map((a, i) => (i === index ? after : a)) };
  submission.markModified('extraction');
  await submission.save();

  const memory =
    after.found && question.type !== 'mcq'
      ? await memoryContexts({ owner: submission.owner, assessment: assessment._id, submission: submission._id }, [{ question, text: after.text }])
      : null;
  const options = { runs: config.grading.runs, questionsPerCall: 1, answerLanguage: assessment.answerLanguage ?? 'en', memory };
  try {
    const graded = await gradeAnswers(provider, [{ question, answer: after }], extraction.pageQuality, options);
    const result = graded.get(String(question._id));
    if (!result) throw new Error('The AI returned no result for this question');
    evaluation.ai = result.ai;
    evaluation.review = result.review;
  } catch (err) {
    logger.warn({ err, evaluationId: String(evaluation._id) }, 'grading the corrected answer failed');
    const ai: AiSuggestion = {
      status: 'failed',
      provider: provider.name,
      model: 'unknown',
      promptVersion: GRADING_PROMPT_VERSION,
      isMock: provider.isMock,
      suggestedMarks: null,
      criteria: [],
      summary: '',
      selfReportedConfidence: null,
      runMarks: [],
      runs: [],
      error: 'Your text was saved, but the AI could not suggest marks for it just now. Save the text again later to retry, or record your own marks.',
      generatedAt: new Date().toISOString(),
    };
    evaluation.ai = ai;
    evaluation.review = routeReview({
      answer: after,
      pageQuality: extraction.pageQuality,
      maxMarks: question.maxMarks,
      aiStatus: 'failed',
      aiError: ai.error,
      isMock: provider.isMock,
      criteria: [],
      runMarks: [],
      criterionDisagreement: false,
      marksAdjusted: false,
      selfReportedConfidence: null,
      answerLanguage: options.answerLanguage,
    });
  }
  evaluation.markModified('ai');
  evaluation.markModified('review');
  await evaluation.save();
  return { before, after };
}
