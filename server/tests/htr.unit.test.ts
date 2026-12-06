import type { ExtractedAnswer } from '@gradewise/shared';
import { describe, expect, it } from 'vitest';
import { associate, clearBest, contentTokens, findQuestionAnchors, isPageFurniture, labelKey, matchLabel, misreadMarker, numberHints, type PagedLine } from '../src/pipeline/htr';
import { routeReview, type RoutingInput } from '../src/pipeline/routing';
import { levenshtein } from '../src/services/htrDataset';

let n = 0;
const line = (text: string, page = 1, confidence = 0.9): PagedLine => ({
  index: ++n,
  page,
  box: [n * 10, 50, n * 10 + 8, 950],
  text,
  meanLogprob: Math.log(confidence),
  minProb: confidence,
  confidence,
  lowConfidence: confidence < 0.6,
  flags: [],
});
const qs = (...labels: string[]) => labels.map((label) => ({ label }));

describe('question labels', () => {
  it('normalises assessment labels', () => {
    expect(labelKey('Q1')).toBe('1');
    expect(labelKey('2(a)')).toBe('2a');
    expect(labelKey('Question 3')).toBe('3');
    expect(labelKey('Essay')).toBeNull();
  });

  it('recognises written question markers and strips them from the answer', () => {
    expect(matchLabel('Q.2) Photosynthesis is')).toEqual({ key: '2', strength: 'strong', rest: 'Photosynthesis is' });
    expect(matchLabel('Ans 3: The cell')).toMatchObject({ key: '3', strength: 'strong', rest: 'The cell' });
    expect(matchLabel('Que 4 b) energy')).toMatchObject({ key: '4b', strength: 'strong' });
    expect(matchLabel('2) Compression reduces')).toMatchObject({ key: '2', strength: 'weak', rest: 'Compression reduces' });
    expect(matchLabel('The answer is 2) maybe')).toBeNull();
  });
});

describe('associate', () => {
  it('assigns lines to the question named by explicit markers, across pages', () => {
    const r = associate(qs('1', '2'), [line('Q1 Plants make food'), line('using sunlight'), line('Q2 Mitochondria', 2), line('release energy', 2)]);
    expect(r.answers[0]!.texts).toEqual(['Plants make food', 'using sunlight']);
    expect(r.answers[0]!.labelMatch).toBe('explicit');
    expect(r.answers[1]!.texts).toEqual(['Mitochondria', 'release energy']);
    expect(r.answers[1]!.lines.map((l) => l.page)).toEqual([2, 2]);
    expect(r.unassigned).toEqual([]);
  });

  it('treats a numbered list inside an answer as text, not as a new question', () => {
    const r = associate(qs('1', '2', '3'), [
      line('Q3 Advantages:'),
      line('1) reduces bandwidth'),
      line('2) reduces storage'),
    ]);
    expect(r.answers[2]!.texts).toEqual(['Advantages:', '1) reduces bandwidth', '2) reduces storage']);
    expect(r.answers[0]!.labelMatch).toBe('missing');
    expect(r.answers[1]!.labelMatch).toBe('missing');
  });

  it('on papers with only bare numbers, a number starts the next unstarted question (marked inferred)', () => {
    const r = associate(qs('1', '2'), [line('1) first answer'), line('• a point'), line('2. second answer')]);
    expect(r.answers[0]!.texts).toEqual(['first answer', '• a point']);
    expect(r.answers[1]!.texts).toEqual(['second answer']);
    expect(r.answers[1]!.labelMatch).toBe('inferred');
  });

  it('ignores bare numbers once the paper uses explicit question markers', () => {
    const r = associate(qs('1', '2', '3', '4'), [line('Q4) Explain modulation'), line('1) Compression reduces data'), line('2) Filtering removes noise')]);
    expect(r.answers[3]!.texts).toEqual(['Explain modulation', '1) Compression reduces data', '2) Filtering removes noise']);
    expect(r.answers[1]!.lines).toEqual([]);
  });

  it('accepts margin numbers split onto their own line, only in sequence', () => {
    const r = associate(qs('1', '2', '3', '4'), [
      line('Name and roll no'),
      line('1'),
      line('Differentiate image classification'),
      line('4'), // stray digit inside answer 1: not the next question, stays text
      line('classification labels the whole image'),
      line('2'),
      line('Explain the face recognition pipeline'),
      line('3)'),
      line('Traffic sign recognition'),
    ]);
    expect(r.unassigned.map((l) => l.text)).toEqual(['Name and roll no']);
    expect(r.answers[0]!.texts).toEqual(['Differentiate image classification', '4', 'classification labels the whole image']);
    expect(r.answers[1]!.texts).toEqual(['Explain the face recognition pipeline']);
    expect(r.answers[2]!.texts).toEqual(['Traffic sign recognition']);
    expect(r.answers[0]!.labelMatch).toBe('inferred');
    expect(r.answers[3]!.lines).toEqual([]);
  });

  it('keeps text before any marker unassigned instead of guessing', () => {
    const r = associate(qs('1', '2'), [line('Name and roll no'), line('Q2 only this')]);
    expect(r.unassigned.map((l) => l.text)).toEqual(['Name and roll no']);
    expect(r.answers[0]!.lines).toEqual([]);
  });

  it('gives every line to a single-question assessment when no marker is written', () => {
    const r = associate(qs('1'), [line('An essay'), line('continues here')]);
    expect(r.answers[0]!.texts).toEqual(['An essay', 'continues here']);
    expect(r.answers[0]!.labelMatch).toBe('inferred');
  });
});

// Six questions from the real signal-processing assignment (labels as on the paper). The lines below are
// the recogniser's actual readings of two students' papers, where question numbers were misread.
const PAPER = [
  { label: '1', text: 'Explain the role of signal processing in a modern communication system. Discuss how processing is required at the transmitter and receiver.' },
  { label: '2', text: 'Explain the importance of sampling and quantization in the conversion of real-world signals into digital signals for communication applications.' },
  { label: '9', text: 'A speech recording obtained in a crowded environment contains background sounds that make the speaker difficult to understand. Suggest suitable noise-reduction techniques and explain why they would be useful.' },
  { label: '13', text: 'Case Study: An ECG monitoring device is used while a patient is moving. The recorded waveform contains unwanted fluctuations that make analysis difficult. Identify the likely source of the disturbance and suggest a suitable processing approach.' },
  { label: '17', text: 'A recorded speech signal contains unwanted background noise. Explain how noise reduction and filtering can improve the quality of the signal. Mention suitable types of filters.' },
  { label: '18', text: 'A satellite image is used to monitor agricultural land. Explain how image processing can help identify useful information from the image, such as crop areas or changes in land condition.' },
];
const startOf = (r: ReturnType<typeof associate>, q: number) => r.answers[q]!.lines[0]?.text;

describe('locating answers whose question number was not read', () => {
  it('finds an answer from the question text the student copied out ("Q1" read as "all")', () => {
    const r = associate(PAPER, [
      line('Asha Rao Application of signal k manage'),
      line('all explain the role of signal processing in modern'),
      line('communication system. Discuss how processing'),
      line('is required at the transmitter and receiver.'),
      line('signal processing is the process of analyzing'),
    ]);
    expect(startOf(r, 0)).toBe('all explain the role of signal processing in modern');
    expect(r.answers[0]!.labelMatch).toBe('inferred');
    expect(r.answers[0]!.located).toEqual({ method: 'question_copy', numberRead: null });
    expect(r.unassigned.map((l) => l.text)).toEqual(['Asha Rao Application of signal k manage']);
  });

  it('uses a heading worded like the question, in any order, only for the next question still to be found', () => {
    const lines = [
      line('Q1 Explain the role of signal processing'),
      line('Noise reduction further improves the quality'), // in Q1's answer: words of Q17, but Q17 is not next
      line('2 Importance of samplely & quantum'),
      line('Sampling measures the amplitude'),
    ];
    const r = associate(PAPER, lines);
    expect(r.answers[0]!.texts).toContain('Noise reduction further improves the quality');
    expect(r.answers[4]!.lines).toEqual([]);
    expect(startOf(r, 1)).toBe('2 Importance of samplely & quantum');
    expect(r.answers[1]!.located?.method).toBe('question_heading');
  });

  it('never guesses between two questions that fit a line equally well', () => {
    // Q9 and Q17 are both about removing background noise from speech.
    const anchors = findQuestionAnchors(PAPER, [line('background noise reduction in speech')]);
    expect(anchors[0]!.map((a) => a.question).sort()).toEqual([2, 4]);
    expect(clearBest(anchors[0]!)).toBeNull();
    // ...but a question that is already answered does not make the line ambiguous.
    expect(clearBest(anchors[0]!, (q) => q === 4)?.question).toBe(4);
  });

  it('reads a partly read number ("913.") as the next question when the line shares its wording', () => {
    const r = associate(PAPER, [line('Q9 crowded speech'), line('filtering removes noise'), line('913. EAG Signal During Patient movement'), line('motion artifact')]);
    expect(startOf(r, 3)).toBe('913. EAG Signal During Patient movement');
    expect(r.answers[3]!.located).toEqual({ method: 'question_number', numberRead: null });
    expect(numberHints('913. EAG')).toContain(13);
    expect(numberHints('2 Band pass filtering')).toEqual([]); // a list item, not a misread marker
  });

  it('overrules a written number that the copied question contradicts, and says what was read', () => {
    const r = associate(PAPER, [
      line('Q17 Noise reduction and filtering in speech'),
      line('a low pass filter removes hiss'),
      line('Q13! Image Processing for Agricultural satellite image.'),
      line('crop areas can be identified'),
    ]);
    expect(startOf(r, 5)).toBe('Q13! Image Processing for Agricultural satellite image.');
    expect(r.answers[5]!.located?.numberRead).toBe('13');
    expect(r.answers[3]!.lines).toEqual([]);
  });

  it('ignores a misread number far out of order so the real copied question keeps its answer', () => {
    const r = associate(PAPER, [
      line('all explain the role of social processing in modern'),
      line('communication system. Discuss halo processing'),
      line('Q13 ECG patient moving'),
      line('motion artifacts'),
      line('Q1$p. Image enhomemof Restoration, &'),
      line('Q17 noise reduction filtering'),
    ]);
    expect(startOf(r, 0)).toBe('all explain the role of social processing in modern');
    expect(r.answers[3]!.texts).toContain('Q1$p. Image enhomemof Restoration, &');
  });

  it('keeps marker-only behaviour when questions have no text', () => {
    const r = associate(qs('1', '2'), [line('all explain the role of signal processing'), line('Q2 answer')]);
    expect(r.answers[0]!.lines).toEqual([]);
    expect(contentTokens('Q13! Image-processing, 2fmax')).toEqual(['image', 'processing']);
  });
});

describe('page furniture', () => {
  const at = (text: string, y0: number, y1: number) => ({ text, box: [y0, 50, y1, 900] as [number, number, number, number] });
  it('drops notebook headers and edge page numbers but keeps answer text', () => {
    expect(isPageFurniture(at('Date', 20, 40))).toBe(true);
    expect(isPageFurniture(at('classmate )', 15, 35))).toBe(true);
    expect(isPageFurniture(at('(page', 30, 50))).toBe(true);
    expect(isPageFurniture(at('7', 950, 970))).toBe(true);
    expect(isPageFurniture(at('2', 400, 420))).toBe(false); // a question number mid-page
    expect(isPageFurniture(at('Data is processed on the page by the model', 20, 40))).toBe(false);
    expect(isPageFurniture(at('Dates of the experiment were fixed', 500, 520))).toBe(false);
  });
});

describe('routing with HTR confidence', () => {
  const base = (over: Partial<ExtractedAnswer>): RoutingInput => ({
    answer: {
      questionId: 'a'.repeat(24),
      found: true,
      text: 'x',
      pages: [1],
      regions: [],
      legibility: 'clear',
      labelMatch: 'explicit',
      illegibleSpans: 0,
      notes: '',
      readAgreement: null,
      secondReadText: null,
      ...over,
    },
    pageQuality: [],
    maxMarks: 2,
    aiStatus: 'ok',
    aiError: null,
    isMock: false,
    criteria: [],
    runMarks: [1],
    criterionDisagreement: false,
    marksAdjusted: false,
    selfReportedConfidence: null,
  });
  const rec = (low: number, calibrated = false) => ({ engine: 'htr' as const, model: 'm', meanConfidence: 0.8, minConfidence: 0.3, lowConfidenceLines: low, calibrated });
  const lines = (k: number) => Array.from({ length: k }, () => ({ page: 1, box: [0, 0, 1, 1] as [number, number, number, number], text: 't', confidence: 0.9, lowConfidence: false }));

  it('flags low-confidence lines and says when confidence is uncalibrated', () => {
    const r = routeReview(base({ legibility: 'partly_legible', recognition: rec(1), lines: lines(10) }));
    const reason = r.reasons.find((x) => x.code === 'LOW_RECOGNITION_CONFIDENCE');
    expect(reason?.level).toBe('recommended');
    expect(reason?.message).toContain('not calibrated');
    expect(r.signals.lowConfidenceLines).toBe(1);
    expect(r.reasons.some((x) => x.code === 'EXTRACTION_PARTLY_LEGIBLE')).toBe(false);
  });

  it('says how an answer without a readable question number was found', () => {
    const copy = routeReview(base({ labelMatch: 'inferred', located: { method: 'question_copy', numberRead: null } }));
    const reason = copy.reasons.find((x) => x.code === 'QUESTION_MATCH_INFERRED');
    expect(reason?.level).toBe('recommended');
    expect(reason?.message).toContain('copied out');
    const overruled = routeReview(base({ labelMatch: 'inferred', located: { method: 'question_heading', numberRead: '13' } }));
    expect(overruled.level).toBe('required');
    expect(overruled.reasons.find((x) => x.code === 'QUESTION_MATCH_INFERRED')?.message).toContain('"13"');
  });

  it('requires review when awarded marks rest on a line the recogniser was unsure about', () => {
    const answerLines = [
      { page: 1, box: [0, 0, 1, 1] as [number, number, number, number], text: 'photosynthesis makes glucose', confidence: 0.9, lowConfidence: false },
      { page: 2, box: [0, 0, 1, 1] as [number, number, number, number], text: 'using light energy from the sun', confidence: 0.4, lowConfidence: true },
    ];
    const crit = (id: string, quote: string, marks = 1) => ({
      criterionId: id,
      verdict: 'met' as const,
      awardedMarks: marks,
      maxMarks: 1,
      evidence: [{ quote, verified: true, similarity: 1 }],
      explanation: '',
    });
    const r = routeReview({
      ...base({ legibility: 'partly_legible', recognition: rec(1), lines: answerLines }),
      criteria: [crit('a'.repeat(24), 'photosynthesis makes glucose'), crit('b'.repeat(24), 'using light energy from the sun')],
      runMarks: [2, 2],
    });
    const flagged = r.reasons.filter((x) => x.code === 'EVIDENCE_ON_UNCERTAIN_READING');
    expect(flagged.map((x) => x.criterionId)).toEqual(['b'.repeat(24)]);
    expect(flagged[0]!.message).toContain('page 2');
    expect(r.level).toBe('required');
  });

  it('never leaves an answer with a doubtful line as routine, even when grading runs agree', () => {
    const answerLines = [
      { page: 1, box: [0, 0, 1, 1] as [number, number, number, number], text: 'photosynthesis makes glucose', confidence: 0.9, lowConfidence: false },
      // 1 doubtful line in 5: under the share that alone makes review required.
      ...['plants need water', 'and carbon dioxide', 'chlorophyll is green'].map((text) => ({ page: 1, box: [0, 0, 1, 1] as [number, number, number, number], text, confidence: 0.9, lowConfidence: false })),
      { page: 1, box: [0, 0, 1, 1] as [number, number, number, number], text: 'in the leaves', confidence: 0.4, lowConfidence: true },
    ];
    const r = routeReview({
      ...base({ legibility: 'partly_legible', recognition: rec(1), lines: answerLines }),
      criteria: [
        { criterionId: 'a'.repeat(24), verdict: 'met', awardedMarks: 1, maxMarks: 1, evidence: [{ quote: 'photosynthesis makes glucose', verified: true, similarity: 1 }], explanation: '' },
      ],
      runMarks: [1, 1],
    });
    expect(r.level).toBe('recommended');
    expect(r.reasons.some((x) => x.code === 'EVIDENCE_ON_UNCERTAIN_READING')).toBe(false);
  });

  it('requires review when many lines are uncertain', () => {
    const r = routeReview(base({ legibility: 'partly_legible', recognition: rec(3, true), lines: lines(8) }));
    expect(r.level).toBe('required');
  });
});

describe('levenshtein', () => {
  it('counts character edits', () => {
    expect(levenshtein('memtorship', 'membership')).toBe(2);
    expect(levenshtein('', 'abc')).toBe(3);
    expect(levenshtein('same', 'same')).toBe(0);
  });
});

describe('associate: answers written out of order', () => {
  const EXAM = [
    { label: '1', type: 'mcq' as const, text: 'Which algorithm is supervised?' },
    { label: '2', type: 'mcq' as const, text: 'Which metric is used for regression?' },
    { label: '21', type: 'written' as const, text: 'Define supervised learning.' },
    { label: '25', type: 'written' as const, text: 'List out any 2 major applications of data science.' },
    { label: '26', type: 'written' as const, text: 'Distinguish between structured and semi-structured data.' },
  ];
  const mcqLine = (text: string) => ({ ...line(text), flags: ['mcq_constrained'] });

  it('starts a written answer out of order when the line copies the question, and MCQs written last', () => {
    const r = associate(EXAM, [
      line('21. Supervised learning uses labelled data'),
      line('26. Distinguished between structured and semi-structured data'),
      line('structured data is well organised'),
      line('25 list out 2 major applications of data science'),
      line('1. Financial sector'),
      line('2. Transportation'),
      mcqLine('1. D'),
      mcqLine('2. C'),
    ]);
    expect(r.answers.map((a) => a.labelMatch)).toEqual(['explicit', 'explicit', 'explicit', 'inferred', 'explicit']);
    expect(r.answers[0]!.texts).toEqual(['D']);
    expect(r.answers[1]!.texts).toEqual(['C']);
    // The numbered list inside answer 25 stays in answer 25: "1. Financial sector" is not an MCQ answer.
    expect(r.answers[3]!.texts).toEqual(['25 list out 2 major applications of data science', '1. Financial sector', '2. Transportation']);
    expect(r.answers[4]!.texts).toEqual(['Distinguished between structured and semi-structured data', 'structured data is well organised']);
  });

  it('does not jump back to an earlier question on a bare number the line does not back', () => {
    const r = associate(EXAM, [line('25. two applications'), line('21. it uses tagged examples'), line('more text')]);
    expect(r.answers[2]!.labelMatch).toBe('missing');
    expect(r.answers[3]!.texts).toEqual(['two applications', '21. it uses tagged examples', 'more text']);
  });

  describe('a Q marker whose digit was read as a letter', () => {
    const DEMO = [
      { label: '1', type: 'mcq' as const, text: 'Which of these is a supervised learning task?' },
      { label: '5', type: 'written' as const, text: 'Define machine learning.' },
      { label: '6', type: 'written' as const, text: 'Explain the difference between classification and regression. Give one example of each.' },
      { label: '7', type: 'written' as const, text: 'Why do we split a dataset into a training set and a test set?' },
      { label: '8', type: 'written' as const, text: 'What is a confusion matrix?' },
      { label: '9', type: 'written' as const, text: 'Give two ways to reduce overfitting.' },
    ];

    it('maps the marker to the next question expected ("QB." for Q8, "QG." for Q9)', () => {
      expect(misreadMarker('QB. It is a table')).toEqual([8, 6]);
      expect(misreadMarker('Que. something')).toEqual([]);
      const r = associate(DEMO, [
        line('Q5. Machine learning means the computer learns from data.'),
        line('Q6. Classification gives classes. Regression is used for numbers.'),
        line('Q7. We test the model on data it has not seen.'),
        line('QB. It is a table used to check the accuracy of a classifier.'),
        line('QG. ( a ) Use more data.'),
      ]);
      expect(r.answers[4]).toMatchObject({ labelMatch: 'inferred', located: { method: 'question_number' }, texts: ['It is a table used to check the accuracy of a classifier.'] });
      expect(r.answers[5]).toMatchObject({ labelMatch: 'inferred', texts: ['( a ) Use more data.'] });
      expect(r.answers[3]!.texts).toEqual(['We test the model on data it has not seen.']);
    });

    it("takes an out-of-order answer only when the line shares the question's wording", () => {
      const r = associate(DEMO, [
        line('QB. Classification predicts categories such as pass or fail. Regression predicts a number'),
        line('Q5. ML is a method where a model learns from examples'),
        line('Q7. To check performance on unseen data.'),
      ]);
      expect(r.answers[2]).toMatchObject({ labelMatch: 'inferred', texts: ['Classification predicts categories such as pass or fail. Regression predicts a number'] });
      expect(r.answers[4]!.labelMatch).toBe('missing'); // not Q8: the line is about classification
    });

    it('ignores letter markers on papers that do not number answers with Q', () => {
      const r = associate(DEMO, [line('5. Machine learning learns from data'), line('QB. It is a table')]);
      expect(r.answers[4]!.labelMatch).toBe('missing');
    });
  });
});
