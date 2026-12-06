import { createHash } from 'node:crypto';
import { config } from '../config';
import { logger } from '../logger';

/**
 * Turns text into a unit-length vector so that cosine similarity measures closeness of meaning.
 *
 * The default runs a small sentence-embedding model (all-MiniLM-L6-v2, 384 dimensions, ~23 MB ONNX)
 * inside the Node process with transformers.js. It needs no API key and no student text leaves the
 * server. The model file is downloaded once into EMBEDDING_CACHE_DIR.
 */
export interface Embedder {
  /** Stored with every vector: vectors from different models are never compared. */
  readonly model: string;
  embed(texts: string[]): Promise<number[][]>;
}

type Extractor = (texts: string[], options: { pooling: 'mean'; normalize: boolean }) => Promise<{ tolist(): number[][] }>;

export class LocalEmbedder implements Embedder {
  readonly model: string;
  private extractor: Promise<Extractor> | null = null;

  constructor(model = config.memory.embeddingModel) {
    this.model = model;
  }

  private load(): Promise<Extractor> {
    this.extractor ??= (async () => {
      const t0 = Date.now();
      const { pipeline, env } = await import('@huggingface/transformers');
      env.cacheDir = config.memory.cacheDir;
      const extractor = (await pipeline('feature-extraction', this.model, { dtype: 'q8' })) as unknown as Extractor;
      logger.info({ model: this.model, ms: Date.now() - t0 }, 'embedding model loaded');
      return extractor;
    })().catch((err) => {
      this.extractor = null; // allow a later retry (e.g. the network was down at first use)
      throw err;
    });
    return this.extractor;
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const extractor = await this.load();
    const out = await extractor(texts.map((t) => t.slice(0, 2000)), { pooling: 'mean', normalize: true });
    return out.tolist();
  }
}

/**
 * Deterministic bag-of-words embedder: lexical overlap only. Used by automated tests (no model
 * download) — never by the running application.
 */
export class HashingEmbedder implements Embedder {
  readonly model = 'hash-bow-256';
  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((text) => {
      const v = new Array<number>(256).fill(0);
      for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
        const h = createHash('md5').update(word).digest();
        v[h[0]! % 256]! += 1;
      }
      const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
      return v.map((x) => x / norm);
    });
  }
}

let instance: Embedder | null = null;
export function getEmbedder(): Embedder {
  instance ??= new LocalEmbedder();
  return instance;
}
/** Test hook. */
export function setEmbedder(embedder: Embedder | null): void {
  instance = embedder;
}

export const cosine = (a: readonly number[], b: readonly number[]): number => {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i]! * (b[i] ?? 0);
  return dot;
};

export const textHash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 32);
