import { describe, expect, it } from 'vitest';
import { criteriaTotal, draftFromImport, draftSnapshot, draftTotalMarks, duplicateQuestion, emptyDraft, emptyQuestion, marksBalance, needsAttention, validateDraft } from './rubric';
import type { AssessmentDraft } from './rubric';

function validDraft(): AssessmentDraft {
  const d = emptyDraft();
  d.title = 'Physics test';
  const q = d.questions[0]!;
  q.text = 'State Newton’s first law.';
  q.maxMarks = '3';
  q.modelAnswer = 'A body stays at rest or in uniform motion unless acted on by a force.';
  q.criteria = [
    { key: 'a', description: 'States that bodies stay at rest or moving', marks: '2' },
    { key: 'b', description: 'Mentions external force', marks: '1' },
  ];
  return d;
}

describe('rubric marks balance', () => {
  it('sums half marks without drift', () => {
    const q = validDraft().questions[0]!;
    q.criteria = [
      { key: '1', description: 'x', marks: '0.5' },
      { key: '2', description: 'y', marks: '1.5' },
      { key: '3', description: 'z', marks: '0.5' },
    ];
    expect(criteriaTotal(q)).toBe(2.5);
  });

  it('reports balanced, short and over-allocated criteria', () => {
    const q = validDraft().questions[0]!;
    expect(marksBalance(q)).toMatchObject({ total: 3, max: 3, balanced: true, remaining: 0 });
    q.criteria[1]!.marks = '0.5';
    expect(marksBalance(q)).toMatchObject({ balanced: false, remaining: 0.5 });
    q.criteria[1]!.marks = '2';
    expect(marksBalance(q)).toMatchObject({ balanced: false, remaining: -1 });
  });

  it('totals the assessment from question maximums', () => {
    const d = validDraft();
    d.questions.push({ ...emptyQuestion(d.questions), maxMarks: '2.5' });
    expect(draftTotalMarks(d)).toBe(5.5);
  });
});

describe('validateDraft', () => {
  it('accepts a complete rubric and returns trimmed input', () => {
    const d = validDraft();
    d.title = '  Physics test  ';
    const res = validateDraft(d);
    expect(res.errors).toEqual({});
    expect(res.input?.title).toBe('Physics test');
    expect(res.input?.questions[0]?.criteria).toHaveLength(2);
  });

  it('flags criteria that do not add up to the maximum on the question', () => {
    const d = validDraft();
    d.questions[0]!.criteria[1]!.marks = '2';
    const res = validateDraft(d);
    expect(res.input).toBeNull();
    expect(res.errors['questions.0.criteria']).toMatch(/add up/i);
  });

  it('rejects marks that are not half steps, next to the right criterion', () => {
    const d = validDraft();
    d.questions[0]!.criteria[0]!.marks = '1.3';
    const res = validateDraft(d);
    expect(res.errors['questions.0.criteria.0.marks']).toMatch(/0\.5/);
  });

  it('asks for missing numbers and fields', () => {
    const d = validDraft();
    d.title = '';
    d.questions[0]!.maxMarks = '';
    d.questions[0]!.criteria[0]!.marks = 'abc';
    const res = validateDraft(d);
    expect(res.errors.title).toBeTruthy();
    expect(res.errors['questions.0.maxMarks']).toBe('Enter the maximum marks');
    expect(res.errors['questions.0.criteria.0.marks']).toBe('Enter a number');
  });

  it('flags duplicate question numbers on the repeated question', () => {
    const d = validDraft();
    const copy = { ...validDraft().questions[0]!, key: 'dup', label: d.questions[0]!.label };
    d.questions.push(copy);
    expect(validateDraft(d).errors['questions.1.label']).toMatch(/unique/i);
  });

  it('keeps server ids for existing questions but not for duplicates', () => {
    const d = validDraft();
    d.questions[0]!.id = 'a'.repeat(24);
    const dup = duplicateQuestion(d.questions[0]!, d.questions);
    expect(dup.id).toBeUndefined();
    expect(dup.label).toBe('2');
    expect(validateDraft(d).input?.questions[0]?.id).toBe('a'.repeat(24));
  });
});

describe('draftSnapshot', () => {
  it('ignores local keys so only real edits count as changes', () => {
    const a = validDraft();
    const b = validDraft();
    b.questions[0]!.key = 'different';
    expect(draftSnapshot(a)).toBe(draftSnapshot(b));
    b.title = 'Changed';
    expect(draftSnapshot(a)).not.toBe(draftSnapshot(b));
  });
});

describe('draftFromImport', () => {
  const imported = {
    title: 'Biology test',
    subject: 'Biology',
    warnings: [],
    readBy: 'gemini:test',
    questions: [
      {
        label: '1',
        text: 'Define photosynthesis.',
        maxMarks: 2,
        modelAnswer: 'Plants make glucose using light.',
        criteria: [{ description: 'Uses light', marks: 2 }],
        criteriaSource: 'answer_key' as const,
        gradingNotes: '',
        questionPage: 1,
        answerPage: 1,
        issues: [],
      },
      {
        label: '2',
        text: 'Name the powerhouse of the cell.',
        maxMarks: null,
        modelAnswer: 'Mitochondria',
        criteria: [],
        criteriaSource: 'suggested' as const,
        gradingNotes: '',
        questionPage: 1,
        answerPage: null,
        issues: ['Neither document states the marks for this question. Enter them.'],
      },
    ],
  };

  it('turns the reading into an editable draft, leaving unknown marks empty', () => {
    const { draft, notes } = draftFromImport(imported);
    expect(draft.title).toBe('Biology test');
    expect(draft.questions.map((q) => q.maxMarks)).toEqual(['2', '']);
    expect(draft.questions[1]!.criteria).toHaveLength(1);
    expect(validateDraft(draft).errors['questions.1.maxMarks']).toBe('Enter the maximum marks');
    expect(needsAttention(notes[draft.questions[0]!.key])).toBe(false);
    expect(needsAttention(notes[draft.questions[1]!.key])).toBe(true);
  });

  it('a complete reading validates as an assessment without edits', () => {
    const { draft } = draftFromImport({ ...imported, questions: [imported.questions[0]!] });
    expect(validateDraft(draft).input?.questions[0]).toMatchObject({ label: '1', maxMarks: 2 });
  });
});

describe('multiple-choice questions', () => {
  it('needs only the correct option: one full-marks criterion and a default answer key are generated', () => {
    const d = validDraft();
    const q = d.questions[0]!;
    q.type = 'mcq';
    q.correctOption = ' b ';
    q.modelAnswer = '';
    q.maxMarks = '1';
    q.criteria = [{ key: 'x', description: '', marks: '' }];
    const { input, errors } = validateDraft(d);
    expect(errors).toEqual({});
    expect(input?.questions[0]).toMatchObject({
      type: 'mcq',
      correctOption: 'b',
      modelAnswer: 'Correct option: b',
      criteria: [{ description: 'Chose the correct option', marks: 1 }],
    });
  });

  it('asks for the correct option', () => {
    const d = validDraft();
    d.questions[0]!.type = 'mcq';
    d.questions[0]!.correctOption = '';
    expect(validateDraft(d).errors['questions.0.correctOption']).toMatch(/correct option/i);
  });

  it('keeps the written rubric when switched back to a written answer', () => {
    const d = validDraft();
    d.questions[0]!.type = 'mcq';
    d.questions[0]!.correctOption = 'C';
    d.questions[0]!.type = 'written';
    expect(validateDraft(d).input?.questions[0]).toMatchObject({ type: 'written', correctOption: '', criteria: [{ marks: 2 }, { marks: 1 }] });
  });
});
