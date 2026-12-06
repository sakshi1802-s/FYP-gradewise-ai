/**
 * End-to-end evaluation on a public teacher-marked dataset:
 *   Dinesh K P, "A Dataset of Digitized Student Examination Papers, Answer Keys, and Manual Evaluations
 *   for Automated Grading Research", Mendeley Data, v1, 2026. doi:10.17632/sf3kvjwknt.1 (CC BY 4.0)
 *   50 scanned handwritten papers, 20 MCQs (1 mark) + 15 short answers (2 marks), item-level teacher marks.
 *
 *   npx tsx scripts/eval-dataset.ts read  [--dir <dataset>] [--from 1] [--to 50]
 *       Stage 2: send every Student_N.pdf to htr-service and cache the raw line readings
 *       (.data/eval/mendeley/htr/Student_N.json). Already-read papers are skipped.
 *
 *   npx tsx scripts/eval-dataset.ts score [--dir <dataset>] [--memory-train 15] [--legacy-locate] [--out report.json]
 *       Stages 3–5 on the cached readings, compared with the teacher's marks:
 *        - locate: was an answer found where the teacher marked one?
 *        - MCQ:    option read vs the option in the teacher's sheet; marks by answer-key match.
 *        - written answers, grading memory: students 1..K act as papers the teacher has already marked;
 *          for the others the memory's estimate (similar teacher-marked answers) is compared with the
 *          teacher's marks, next to simple baselines. Needs no API key.
 *        - written answers, AI grading: only when GEMINI_API_KEY is set. Two runs per answer as in the app,
 *          without and with the grading memory (3 nearest teacher-marked answers from students 1..K).
 *       Writes .data/eval/mendeley/report.json and prints a summary.
 *
 *   npx tsx scripts/eval-dataset.ts assessment [--dir <dataset>]
 *       Writes the dataset's question paper and answer key as an assessment (POST /api/assessments body)
 *       to .data/eval/mendeley/assessment.json, for demonstrating the app on the same papers.
 *
 * Uses the dataset's anonymised marks file only (Teacher_manual_marks_Anonymized.csv).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type ExtractedAnswer, type Extraction, type MemoryContext, roundToMarkStep } from '@gradewise/shared';
import type { AiProvider } from '../src/ai/types';
import { Types } from 'mongoose';
import { aiConfigured, getAiProvider } from '../src/ai';
import { repoRoot } from '../src/config';
import type { IQuestion } from '../src/models';
import { cosine, LocalEmbedder } from '../src/memory/embedder';
import { estimateFrom, MEMORY_PROMPT_MIN_SIMILARITY } from '../src/memory';
import { gradeAnswers } from '../src/pipeline/grade';
import { callHtrService, extractionFromHtrResults, mcqHints, type ServiceResult } from '../src/pipeline/htr';
import { readChosenOption } from '../src/pipeline/mcq';

/* ------------------------------------------------------------------ args */

const [mode = 'score', ...rest] = process.argv.slice(2);
const arg = (name: string, fallback: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 && rest[i + 1] ? rest[i + 1]! : fallback;
};
const dataDir = path.resolve(arg('dir', path.join(repoRoot, '..', 'datasets', 'mendeley-sf3kvjwknt')));
const outDir = path.join(repoRoot, '.data', 'eval', 'mendeley');
const htrDir = path.join(outDir, 'htr');
mkdirSync(htrDir, { recursive: true });
const STUDENTS = Array.from({ length: 50 }, (_, i) => i + 1);

/* --------------------------------------------------------- dataset files */

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === ',' && !quoted) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** The assessment as a teacher would enter it: 20 MCQs (1 mark) and 15 written questions (2 marks). */
function loadQuestions(): IQuestion[] {
  const paper = readFileSync(path.join(dataDir, 'Question.txt'), 'utf8').split(/\r?\n/);
  const stems = new Map<number, string[]>();
  let current = 0;
  for (const line of paper) {
    const m = line.match(/^(\d{1,2})\.\s+(.*)$/);
    if (m) {
      current = Number(m[1]);
      stems.set(current, [m[2]!.trim()]);
    } else if (current && /^[A-D]\.\s/.test(line.trim())) stems.get(current)!.push(line.trim());
  }
  const key = readFileSync(path.join(dataDir, 'answerkey.txt'), 'utf8').split(/\r?\n/).slice(1).filter(Boolean).map(parseCsvLine);
  return key.map(([n, type, answer]) => {
    const label = String(Number(n));
    const mcq = type === 'MCQ';
    const maxMarks = mcq ? 1 : 2;
    return {
      _id: new Types.ObjectId(),
      type: mcq ? 'mcq' : 'written',
      correctOption: mcq ? answer! : '',
      label,
      text: (stems.get(Number(n)) ?? [`Question ${label}`]).join('\n'),
      maxMarks,
      modelAnswer: mcq ? `Option ${answer}` : answer!,
      gradingNotes: '',
      criteria: [
        {
          _id: new Types.ObjectId(),
          description: mcq ? `Chooses option ${answer}` : 'Conveys the key point(s) of the answer key; partial credit for an incomplete or partly correct answer.',
          marks: maxMarks,
        },
      ],
    } satisfies IQuestion;
  });
}

interface TeacherRow {
  student: number;
  /** Q1–Q20: option chosen ('' = not answered). */
  options: string[];
  /** Q21–Q35: marks, null = not marked (blank / NC). */
  marks: (number | null)[];
  mcqMark: number;
}
function loadTeacherMarks(): Map<number, TeacherRow> {
  const rows = readFileSync(path.join(dataDir, 'Teacher_manual_marks_Anonymized.csv'), 'utf8').split(/\r?\n/).slice(1).filter(Boolean).map(parseCsvLine);
  const out = new Map<number, TeacherRow>();
  for (const r of rows) {
    const student = Number(r[0]!.replace(/\D/g, ''));
    const cells = r.slice(5);
    out.set(student, {
      student,
      options: cells.slice(0, 20).map((c) => (/^[A-D]$/i.test(c) ? c.toUpperCase() : '')),
      // "NC" = no mark awarded (blank or skipped, per the dataset README); "NM" (once, undefined) is read the same way.
      marks: cells.slice(20, 35).map((c) => (c.trim() === '' || !Number.isFinite(Number(c)) ? null : Number(c))),
      mcqMark: Number(r[2]),
    });
  }
  return out;
}

const pagesOf = (result: ServiceResult) => result.pages.map((p, i) => ({ page: i + 1, fileIndex: 0, pageInFile: p.page }));
const cached = (n: number) => path.join(htrDir, `Student_${n}.json`);

/* ------------------------------------------------------------------ read */

async function read(): Promise<void> {
  const from = Number(arg('from', '1'));
  const to = Number(arg('to', '50'));
  const hints = mcqHints(loadQuestions());
  for (const n of STUDENTS.filter((s) => s >= from && s <= to)) {
    if (existsSync(cached(n))) continue;
    const pdf = path.join(dataDir, 'student_pdf', `Student_${n}.pdf`);
    const t0 = Date.now();
    const result = await callHtrService({ mimeType: 'application/pdf', name: `Student_${n}.pdf`, data: readFileSync(pdf) }, 6, undefined, hints);
    const seconds = (Date.now() - t0) / 1000;
    writeFileSync(cached(n), JSON.stringify({ seconds, result }));
    const lines = result.pages.reduce((s, p) => s + p.lines.length, 0);
    console.log(`Student_${n}: ${result.pages.length} pages, ${lines} lines, ${seconds.toFixed(0)} s (${result.model})`);
  }
}

/* ----------------------------------------------------------------- score */

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : 'n/a');
function pearson(x: number[], y: number[]): number {
  const mx = mean(x);
  const my = mean(y);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  x.forEach((xi, i) => {
    sxy += (xi - mx) * (y[i]! - my);
    sxx += (xi - mx) ** 2;
    syy += (y[i]! - my) ** 2;
  });
  return sxy / Math.sqrt(sxx * syy);
}

async function score(): Promise<void> {
  const questions = loadQuestions();
  const mcqs = questions.filter((q) => q.type === 'mcq');
  const written = questions.filter((q) => q.type === 'written');
  const teacher = loadTeacherMarks();
  const papers = STUDENTS.filter((n) => existsSync(cached(n)));
  if (!papers.length) throw new Error('No cached readings: run "read" first.');
  const K = Number(arg('memory-train', '15'));
  // Ablation: the earlier answer-location rules (bare numbers only in order, never backed by the line).
  const legacyLocate = rest.includes('--legacy-locate');

  // Dataset sanity check: the teacher's MCQ totals against the answer key applied to the recorded options.
  const keyTotals = [...teacher.values()].map((t) => ({ t, key: t.options.filter((o, i) => o && o === mcqs[i]!.correctOption).length }));
  const mcqTotalsAgree = keyTotals.filter((x) => x.key === x.t.mcqMark).length;

  const extractions = new Map<number, ExtractedAnswer[]>();
  const pageQualities = new Map<number, Extraction['pageQuality']>();
  let readSeconds = 0;
  let pages = 0;
  for (const n of papers) {
    const { seconds, result } = JSON.parse(readFileSync(cached(n), 'utf8')) as { seconds: number; result: ServiceResult };
    readSeconds += seconds;
    pages += result.pages.length;
    const extraction = extractionFromHtrResults(questions, [result], pagesOf(result), seconds, { outOfOrder: !legacyLocate });
    extractions.set(n, extraction.answers);
    pageQualities.set(n, extraction.pageQuality);
  }

  /* ---- stage 3: answers located ---- */
  const locate = { mcqAnswered: 0, mcqFound: 0, writtenAnswered: 0, writtenFound: 0, writtenBlank: 0, writtenBlankFound: 0 };
  /* ---- stage 4a: MCQ ---- */
  const mcq = { answered: 0, optionRead: 0, optionCorrect: 0, marksAgree: 0, unclear: 0, wrongRead: 0 };
  const confusions: Record<string, number> = {};
  for (const n of papers) {
    const t = teacher.get(n)!;
    const answers = extractions.get(n)!;
    mcqs.forEach((q, i) => {
      const truth = t.options[i]!;
      const a = answers[questions.indexOf(q)]!;
      if (!truth) return;
      locate.mcqAnswered += 1;
      mcq.answered += 1;
      if (a.found) locate.mcqFound += 1;
      const chosen = a.found ? readChosenOption(a.text, q.correctOption).option : null;
      if (chosen) mcq.optionRead += 1;
      else mcq.unclear += 1;
      if (chosen === truth) mcq.optionCorrect += 1;
      else if (chosen) {
        mcq.wrongRead += 1;
        confusions[`${truth}→${chosen}`] = (confusions[`${truth}→${chosen}`] ?? 0) + 1;
      }
      const truthMarks = truth === q.correctOption ? 1 : 0;
      if (chosen && (chosen === q.correctOption ? 1 : 0) === truthMarks) mcq.marksAgree += 1;
    });
    written.forEach((q, i) => {
      const a = answers[questions.indexOf(q)]!;
      if (t.marks[i] === null) {
        locate.writtenBlank += 1;
        if (a.found) locate.writtenBlankFound += 1;
      } else {
        locate.writtenAnswered += 1;
        if (a.found) locate.writtenFound += 1;
      }
    });
  }

  /* ---- stage 5 for MCQs: routed exactly as in the app. Which suggestions reach the teacher unflagged? ---- */
  const noModel: AiProvider = {
    name: 'none',
    isMock: false,
    generateStructured: () => Promise.reject(new Error('MCQ grading never calls a model')),
  };
  const mcqRouting = { suggested: 0, routine: 0, routineWrongMarks: 0, flagged: 0, flaggedWrongMarks: 0, noSuggestion: 0 };
  for (const n of papers) {
    const t = teacher.get(n)!;
    const answers = extractions.get(n)!;
    const items = mcqs.map((q) => ({ question: q, answer: answers[questions.indexOf(q)]! }));
    const graded = await gradeAnswers(noModel, items, pageQualities.get(n)!, { runs: 1, questionsPerCall: 20, concurrency: 1, memory: null });
    mcqs.forEach((q, i) => {
      const truth = t.options[i]!;
      if (!truth) return;
      const g = graded.get(String(q._id))!;
      if (g.ai.suggestedMarks === null) {
        mcqRouting.noSuggestion += 1;
        return;
      }
      mcqRouting.suggested += 1;
      const wrongMarks = g.ai.suggestedMarks !== (truth === q.correctOption ? 1 : 0);
      if (g.review.level === 'routine') {
        mcqRouting.routine += 1;
        if (wrongMarks) mcqRouting.routineWrongMarks += 1;
      } else {
        mcqRouting.flagged += 1;
        if (wrongMarks) mcqRouting.flaggedWrongMarks += 1;
      }
    });
  }

  /* ---- stage 4b: grading memory (vector search), simulated teacher marking ---- */
  const embedder = new LocalEmbedder();
  const train = papers.filter((n) => n <= K);
  const test = papers.filter((n) => n > K);
  const mem = { pairs: [] as { teacher: number; estimate: number | null; knn: number | null; mean: number; ref: number }[] };
  /** Per test paper: the memory context each written answer would get in the app (for AI grading with memory). */
  const memoryFor = new Map<number, Map<string, MemoryContext>>();
  const refVectors = await embedder.embed(written.map((q) => q.modelAnswer));
  for (const [wi, q] of written.entries()) {
    const qi = questions.indexOf(q);
    const usable = (n: number) => {
      const a = extractions.get(n)![qi]!;
      const m = teacher.get(n)!.marks[wi];
      return a.found && a.text.replace(/\[illegible\]/g, '').trim().split(/\s+/).length >= 2 && m !== null ? { text: a.text.replace(/\[illegible\]/g, ' '), marks: m! } : null;
    };
    const withPaper = (n: number) => {
      const u = usable(n);
      return u ? { ...u, n } : null;
    };
    const trainItems = train.map(withPaper).filter((x): x is { text: string; marks: number; n: number } => x !== null);
    const testItems = test.map(withPaper).filter((x): x is { text: string; marks: number; n: number } => x !== null);
    if (!testItems.length) continue;
    const trainVecs = await embedder.embed(trainItems.map((x) => x.text));
    const testVecs = await embedder.embed(testItems.map((x) => x.text));
    const qMean = trainItems.length ? mean(trainItems.map((x) => x.marks)) : 1;
    testItems.forEach((item, j) => {
      const hits = trainItems
        .map((x, k) => ({ similarity: cosine(testVecs[j]!, trainVecs[k]!), marks: x.marks, maxMarks: q.maxMarks, text: x.text, n: x.n }))
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, 3);
      const neighbours = hits.filter((h) => h.similarity >= MEMORY_PROMPT_MIN_SIMILARITY);
      if (neighbours.length) {
        const ctx: MemoryContext = {
          embeddingModel: embedder.model,
          store: 'eval-exact-cosine',
          referenceSimilarity: null,
          neighbours: neighbours.map((h) => ({
            evaluationId: `train-${h.n}`,
            similarity: h.similarity,
            marks: h.marks,
            maxMarks: h.maxMarks,
            text: h.text.slice(0, 600),
            studentLabel: `Student ${h.n}`,
          })),
          estimate: estimateFrom(neighbours, q.maxMarks),
          usedInPrompt: true,
        };
        if (!memoryFor.has(item.n)) memoryFor.set(item.n, new Map());
        memoryFor.get(item.n)!.set(String(q._id), ctx);
      }
      const knnW = hits.reduce((s, h) => s + Math.max(h.similarity, 0), 0);
      mem.pairs.push({
        teacher: item.marks,
        estimate: estimateFrom(neighbours, q.maxMarks),
        knn: knnW > 0 ? roundToMarkStep(hits.reduce((s, h) => s + Math.max(h.similarity, 0) * h.marks, 0) / knnW) : null,
        mean: roundToMarkStep(qMean),
        ref: cosine(testVecs[j]!, refVectors[wi]!),
      });
    });
  }
  const withEstimate = mem.pairs.filter((p) => p.estimate !== null);
  const mae = (ps: { teacher: number; v: number }[]) => mean(ps.map((p) => Math.abs(p.teacher - p.v)));
  const exact = (ps: { teacher: number; v: number }[]) => ps.filter((p) => p.teacher === p.v).length / ps.length;
  const memoryReport = {
    trainPapers: train.length,
    testAnswers: mem.pairs.length,
    estimateCoverage: withEstimate.length / mem.pairs.length,
    estimateMae: mae(withEstimate.map((p) => ({ teacher: p.teacher, v: p.estimate! }))),
    estimateExact: exact(withEstimate.map((p) => ({ teacher: p.teacher, v: p.estimate! }))),
    sameAnswersQuestionMeanMae: mae(withEstimate.map((p) => ({ teacher: p.teacher, v: p.mean }))),
    knnTop3Mae: mae(mem.pairs.filter((p) => p.knn !== null).map((p) => ({ teacher: p.teacher, v: p.knn! }))),
    questionMeanMae: mae(mem.pairs.map((p) => ({ teacher: p.teacher, v: p.mean }))),
    referenceSimilarityVsTeacherPearson: pearson(mem.pairs.map((p) => p.ref), mem.pairs.map((p) => p.teacher)),
  };

  /* ---- stage 4b: AI grading of written answers (only with a key) ---- */
  let aiReport: Record<string, unknown> = { skipped: 'GEMINI_API_KEY not set' };
  if (aiConfigured()) {
    const provider = getAiProvider();
    // Two conditions on the same test papers: without the grading memory, and with the 3 nearest
    // teacher-marked answers from students 1–K as examples (what the app does once papers are marked).
    // Two runs each, as in the app, so run agreement and routing are measured too.
    type Row = { teacher: number; ai: number; level: string; key: string };
    const conditions: Record<'withoutMemory' | 'withMemory', { rows: Row[]; failed: number }> = {
      withoutMemory: { rows: [], failed: 0 },
      withMemory: { rows: [], failed: 0 },
    };
    for (const n of test) {
      const answers = extractions.get(n)!;
      const items = written.map((q) => ({ question: q, answer: answers[questions.indexOf(q)]! }));
      for (const [name, memory] of [['withoutMemory', null], ['withMemory', memoryFor.get(n) ?? null]] as const) {
        const graded = await gradeAnswers(provider, items, [], { runs: 2, questionsPerCall: 15, concurrency: 2, memory });
        written.forEach((q, wi) => {
          const t = teacher.get(n)!.marks[wi];
          const g = graded.get(String(q._id));
          if (t == null || !g || !answers[questions.indexOf(q)]!.found) return; // not located: goes to the teacher, no AI involved
          if (g.ai.suggestedMarks === null) conditions[name].failed += 1;
          else conditions[name].rows.push({ teacher: t, ai: g.ai.suggestedMarks, level: g.review.level, key: `${n}:${q.label}` });
        });
      }
      console.log(`graded Student_${n}`);
    }
    const summarise = ({ rows, failed }: { rows: Row[]; failed: number }) => {
      const routine = rows.filter((r) => r.level === 'routine');
      const flagged = rows.filter((r) => r.level !== 'routine');
      const pairs = (rs: Row[]) => rs.map((r) => ({ teacher: r.teacher, v: r.ai }));
      return {
        answers: rows.length,
        noSuggestion: failed,
        mae: mae(pairs(rows)),
        exact: exact(pairs(rows)),
        within05: rows.filter((r) => Math.abs(r.teacher - r.ai) <= 0.5).length / rows.length,
        meanAi: mean(rows.map((r) => r.ai)),
        meanTeacher: mean(rows.map((r) => r.teacher)),
        routineShare: routine.length / rows.length,
        routineMae: routine.length ? mae(pairs(routine)) : null,
        routineExact: routine.length ? exact(pairs(routine)) : null,
        flaggedMae: flagged.length ? mae(pairs(flagged)) : null,
      };
    };
    const both = conditions.withMemory.rows.filter((r) => conditions.withoutMemory.rows.some((x) => x.key === r.key));
    const without = new Map(conditions.withoutMemory.rows.map((r) => [r.key, r]));
    aiReport = {
      model: 'see GEMINI_GRADING_MODELS',
      withoutMemory: summarise(conditions.withoutMemory),
      withMemory: summarise(conditions.withMemory),
      answersWithMemoryExamples: [...memoryFor.values()].reduce((s, m) => s + m.size, 0),
      pairedOnSameAnswers: {
        answers: both.length,
        maeWithout: mae(both.map((r) => ({ teacher: r.teacher, v: without.get(r.key)!.ai }))),
        maeWith: mae(both.map((r) => ({ teacher: r.teacher, v: r.ai }))),
      },
    };
  }

  const report = {
    dataset: 'Mendeley sf3kvjwknt v1 (50 papers; 20 MCQ x 1 + 15 written x 2 marks)',
    reader: JSON.parse(readFileSync(cached(papers[0]!), 'utf8')).result.model,
    papers: papers.length,
    locateRule: legacyLocate ? 'legacy (in order only)' : 'current (out of order when the line backs the number)',
    pages,
    readSecondsPerPage: readSeconds / pages,
    datasetCheck: { mcqTotalsMatchingAnswerKey: `${mcqTotalsAgree}/${keyTotals.length}` },
    locate: {
      mcqFound: pct(locate.mcqFound, locate.mcqAnswered),
      writtenFound: pct(locate.writtenFound, locate.writtenAnswered),
      blankWrittenWithTextFound: pct(locate.writtenBlankFound, locate.writtenBlank),
      raw: locate,
    },
    mcq: {
      optionReadAccuracy: pct(mcq.optionCorrect, mcq.answered),
      marksAgreeWithTeacherSheet: pct(mcq.marksAgree, mcq.answered),
      unclearSentToTeacher: pct(mcq.unclear, mcq.answered),
      readWrongly: pct(mcq.wrongRead, mcq.answered),
      topConfusions: Object.entries(confusions).sort((a, b) => b[1] - a[1]).slice(0, 6),
      raw: mcq,
      routing: {
        /** Suggestions the teacher is not asked to check, and how many of them carry wrong marks. */
        routineShareOfAnswered: pct(mcqRouting.routine, mcq.answered),
        routineWrongMarks: pct(mcqRouting.routineWrongMarks, mcqRouting.routine),
        flaggedWrongMarks: pct(mcqRouting.flaggedWrongMarks, mcqRouting.flagged),
        raw: mcqRouting,
      },
    },
    memory: memoryReport,
    ai: aiReport,
  };
  writeFileSync(path.join(outDir, arg('out', 'report.json')), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

function writeAssessment(): void {
  const input = {
    title: 'Mendeley sample exam (ML basics)',
    subject: 'Machine learning',
    description: 'Public dataset doi:10.17632/sf3kvjwknt.1 — 20 MCQs (1 mark) and 15 short answers (2 marks).',
    answerLanguage: 'en',
    questions: loadQuestions().map((q) => ({
      type: q.type,
      correctOption: q.correctOption,
      label: q.label,
      text: q.text,
      maxMarks: q.maxMarks,
      modelAnswer: q.modelAnswer,
      gradingNotes: q.gradingNotes,
      criteria: q.criteria.map((c) => ({ description: c.description, marks: c.marks })),
    })),
  };
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, 'assessment.json'), JSON.stringify(input, null, 2));
  console.log(`Wrote ${input.questions.length} questions to ${path.join(outDir, 'assessment.json')}`);
}

if (mode === 'read') await read();
else if (mode === 'score') await score();
else if (mode === 'assessment') writeAssessment();
else throw new Error('Usage: eval-dataset.ts read|score|assessment');
