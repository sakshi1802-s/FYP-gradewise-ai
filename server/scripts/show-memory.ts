/**
 * Shows what is in the grading memory (the vector database): one line per stored answer, with the first
 * numbers of its 384-number embedding, and optionally a live similarity search.
 *   npx tsx scripts/show-memory.ts                      list the stored vectors
 *   npx tsx scripts/show-memory.ts "learns from data"   also embed this text and find the closest answers
 * Read only. Student text is printed, so run it only on your own machine.
 */
import { connectDb, disconnectDb } from '../src/db';
import { cosine, getEmbedder } from '../src/memory/embedder';
import { AnswerMemory, Assessment } from '../src/models';

await connectDb();
const rows = await AnswerMemory.find().sort({ assessment: 1, questionId: 1, kind: 1 }).lean();
const assessments = new Map((await Assessment.find().select('title questions._id questions.label').lean()).map((a) => [String(a._id), a]));
const labelOf = (assessmentId: unknown, questionId: unknown) =>
  assessments.get(String(assessmentId))?.questions.find((q) => String(q._id) === String(questionId))?.label ?? '?';

console.log(`Grading memory: collection "answermemories", ${rows.length} vector(s)\n`);
for (const r of rows) {
  const head = r.embedding.slice(0, 5).map((x) => x.toFixed(3)).join(', ');
  const who = r.kind === 'reference' ? 'answer key' : `${r.studentLabel}, marked ${r.marks}/${r.maxMarks}${r.note ? `, note "${r.note}"` : ''}`;
  console.log(`Q${labelOf(r.assessment, r.questionId)}  ${who}`);
  console.log(`    text: ${JSON.stringify(r.text.slice(0, 90))}`);
  console.log(`    vector (${r.embedding.length} numbers, ${r.model}): [${head}, …]`);
}

const query = process.argv[2];
if (query) {
  const [vector] = await getEmbedder().embed([query]);
  const hits = rows
    .filter((r) => r.kind === 'teacher_marked')
    .map((r) => ({ r, similarity: cosine(vector!, r.embedding) }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, 3);
  console.log(`\nClosest marked answers to ${JSON.stringify(query)}:`);
  for (const { r, similarity } of hits) console.log(`  ${similarity.toFixed(3)}  Q${labelOf(r.assessment, r.questionId)} ${r.studentLabel} (${r.marks}/${r.maxMarks}): ${JSON.stringify(r.text.slice(0, 70))}`);
}
await disconnectDb();
