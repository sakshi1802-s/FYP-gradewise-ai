import type { Types } from 'mongoose';
import { config } from '../config';
import { AnswerMemory } from '../models';
import { cosine } from './embedder';

/**
 * Nearest-neighbour search over the AnswerMemory collection (the grading memory's vector database).
 *
 * Two interchangeable drivers behind one interface:
 *  - exact: loads the vectors of ONE question (a class has tens to hundreds of answers per question)
 *           and ranks them by cosine similarity. Exact results on any MongoDB, including the embedded
 *           development database. This is the default.
 *  - atlas: MongoDB Atlas Vector Search (`$vectorSearch`, approximate HNSW) on the same collection,
 *           for large deployments. Index definition: docs/architecture.md → "Grading memory".
 */
export interface VectorQuery {
  owner: Types.ObjectId;
  questionId: Types.ObjectId;
  kind: 'reference' | 'teacher_marked';
  model: string;
  /** Leave out entries from this paper (a paper is never its own example). */
  excludeSubmission?: Types.ObjectId | null;
}

export interface VectorHit {
  evaluation: string | null;
  text: string;
  marks: number | null;
  maxMarks: number;
  studentLabel: string;
  /** The teacher's comment on the decision ('' when none). */
  note: string;
  /** Cosine similarity in [-1, 1]; ~1 = same meaning. */
  similarity: number;
}

export interface VectorStore {
  readonly name: string;
  search(query: VectorQuery, vector: number[], k: number): Promise<VectorHit[]>;
}

const filterOf = (q: VectorQuery) => ({
  owner: q.owner,
  questionId: q.questionId,
  kind: q.kind,
  model: q.model,
  ...(q.excludeSubmission ? { submission: { $ne: q.excludeSubmission } } : {}),
});

export class ExactVectorStore implements VectorStore {
  readonly name = 'mongodb-exact-cosine';
  async search(query: VectorQuery, vector: number[], k: number): Promise<VectorHit[]> {
    const docs = await AnswerMemory.find(filterOf(query)).select('evaluation text marks maxMarks studentLabel note embedding').lean();
    return docs
      .map((d) => ({
        evaluation: d.evaluation ? String(d.evaluation) : null,
        text: d.text,
        marks: d.marks,
        maxMarks: d.maxMarks,
        studentLabel: d.studentLabel,
        note: d.note ?? '',
        similarity: cosine(vector, d.embedding),
      }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, k);
  }
}

export class AtlasVectorStore implements VectorStore {
  readonly name = 'mongodb-atlas-vector-search';
  async search(query: VectorQuery, vector: number[], k: number): Promise<VectorHit[]> {
    const rows = await AnswerMemory.aggregate<VectorHit & { score: number; evaluation: Types.ObjectId | null }>([
      {
        $vectorSearch: {
          index: config.memory.atlasIndex,
          path: 'embedding',
          queryVector: vector,
          numCandidates: Math.max(50, k * 20),
          limit: k,
          filter: filterOf(query),
        },
      },
      { $project: { evaluation: 1, text: 1, marks: 1, maxMarks: 1, studentLabel: 1, note: 1, score: { $meta: 'vectorSearchScore' } } },
    ]);
    // Atlas reports cosine as (1 + cos) / 2; convert back so both drivers return the same scale.
    return rows.map((r) => ({ ...r, note: r.note ?? '', evaluation: r.evaluation ? String(r.evaluation) : null, similarity: 2 * r.score - 1 }));
  }
}

let instance: VectorStore | null = null;
export function getVectorStore(): VectorStore {
  instance ??= config.memory.store === 'atlas' ? new AtlasVectorStore() : new ExactVectorStore();
  return instance;
}
