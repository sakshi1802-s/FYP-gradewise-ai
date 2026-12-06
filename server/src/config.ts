import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const repoRoot = path.resolve(serverRoot, '..');

// Load server/.env when present. In hosted environments variables come from the platform.
const envFile = path.join(serverRoot, '.env');
if (existsSync(envFile) && process.env.GRADEWISE_SKIP_ENV_FILE !== '1') {
  process.loadEnvFile(envFile);
}

const blankToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const opt = <T extends z.ZodType>(schema: T) => z.preprocess(blankToUndefined, schema);
const list = (fallback: string) =>
  opt(z.string().default(fallback)).transform((s) =>
    s
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
  );
const bool = (fallback: boolean) =>
  opt(z.enum(['true', 'false', '1', '0']).default(fallback ? 'true' : 'false')).transform(
    (v) => v === 'true' || v === '1',
  );

const EnvSchema = z.object({
  NODE_ENV: opt(z.enum(['development', 'test', 'production']).default('development')),
  PORT: opt(z.coerce.number().int().positive().default(4000)),
  CLIENT_ORIGIN: opt(z.string().default('http://localhost:5173')),
  /** Defaults to the embedded dev database started by `npm run db`. */
  MONGODB_URI: opt(z.string().default('mongodb://127.0.0.1:27027/gradewise')),
  JWT_SECRET: opt(z.string().min(32, 'JWT_SECRET must be at least 32 characters').optional()),

  AI_PROVIDER: opt(z.enum(['gemini', 'mock']).default('gemini')),
  GEMINI_API_KEY: opt(z.string().optional()),
  /**
   * Ordered fallback chains: the next model is tried when one is overloaded or out of quota.
   * Defaults suit the Gemini free tier as measured on 2026-11-16: gemini-3.8-flash is limited to
   * 20 requests/day there, so the lite model must come first. With a paid key, list a stronger model first.
   */
  GEMINI_EXTRACTION_MODELS: list('gemini-3.5-flash-lite,gemini-3.8-flash'),
  GEMINI_GRADING_MODELS: list('gemini-3.5-flash-lite,gemini-3.8-flash'),
  GEMINI_SECOND_READ_MODELS: list('gemini-3.5-flash-lite,gemini-3.8-flash'),
  AI_REQUESTS_PER_MINUTE: opt(z.coerce.number().positive().default(10)),
  AI_TIMEOUT_MS: opt(z.coerce.number().int().positive().default(120_000)),

  /** Independent grading runs per answer (1 disables the self-consistency signal). */
  GRADING_RUNS: opt(z.coerce.number().int().min(1).max(3).default(2)),
  /** Run a second independent transcription to measure read agreement. */
  SECOND_READ: bool(true),
  GRADING_QUESTIONS_PER_CALL: opt(z.coerce.number().int().min(1).max(20).default(6)),
  /**
   * Grading calls for one paper sent at the same time (question groups × runs). They still pass
   * through the per-minute rate limiter, so this shortens a paper's grading without exceeding quota.
   * 1 = one call after another (the old behaviour).
   */
  GRADING_CONCURRENCY: opt(z.coerce.number().int().min(1).max(12).default(6)),

  /**
   * Who reads the handwriting. "htr" = the project's own trained recogniser (htr-service);
   * "gemini-vision" = Gemini reads the scan directly (kept only as a labelled baseline).
   */
  TRANSCRIPTION_ENGINE: opt(z.enum(['htr', 'gemini-vision']).default('htr')),
  HTR_SERVICE_URL: opt(z.string().default('http://127.0.0.1:8100')),
  HTR_SERVICE_TOKEN: opt(z.string().optional()),
  /** Lines whose (calibrated) confidence is below this reach the grader as "[illegible]". Provisional. */
  HTR_ILLEGIBLE_BELOW: opt(z.coerce.number().min(0).max(1).default(0.15)),
  /** Pages where less of the writing than this ended up in a read line are flagged (provisional). */
  HTR_MIN_INK_COVERAGE: opt(z.coerce.number().min(0).max(1).default(0.85)),
  /** Generous: the small→base cascade needs up to ~3 s per line on a laptop CPU. */
  HTR_TIMEOUT_MS: opt(z.coerce.number().int().positive().default(1_800_000)),
  /** Annotation workspace: where `python -m gradewise_htr.ingest` writes pages/lines, and where releases go. */
  HTR_WORK_DIR: opt(z.string().default(path.join(repoRoot, 'htr', 'data', 'work', 'custom'))),
  HTR_RELEASE_DIR: opt(z.string().default(path.join(repoRoot, 'htr', 'data', 'releases'))),
  /** Deployed model folder; its model_card.json (measured results) is shown in the app. */
  HTR_MODEL_DIR: opt(z.string().default(path.join(repoRoot, 'htr', 'models', 'current'))),
  /** First-pass (fast) model of the cascade; its model card is shown next to the main model's. */
  HTR_FAST_MODEL_DIR: opt(z.string().default(path.join(repoRoot, 'htr', 'models', 'small'))),

  /**
   * Grading memory (stage 4): a vector store of answer-key and teacher-marked answer embeddings.
   * Similar teacher-marked answers are retrieved and shown to the grader as calibration examples.
   */
  GRADING_MEMORY: bool(true),
  /** Local sentence-embedding model (ONNX, runs on the CPU in the Node process; no API key, no data leaves the server). */
  EMBEDDING_MODEL: opt(z.string().default('Xenova/all-MiniLM-L6-v2')),
  EMBEDDING_CACHE_DIR: opt(z.string().default(path.join(repoRoot, '.data', 'models'))),
  /** "exact" = cosine search over the question's vectors in MongoDB (any MongoDB); "atlas" = Atlas Vector Search index. */
  VECTOR_STORE: opt(z.enum(['exact', 'atlas']).default('exact')),
  ATLAS_VECTOR_INDEX: opt(z.string().default('answer_memory_vector')),
  /** How many similar teacher-marked answers to retrieve per answer. */
  MEMORY_TOP_K: opt(z.coerce.number().int().min(1).max(10).default(3)),
  /** With no Gemini key, use the HTR service only; with a key, fall back to Gemini Vision when htr-service is offline. */
  HTR_FALLBACK_TO_VISION: bool(true),

  STORAGE_DRIVER: opt(z.enum(['local', 'gridfs']).default('local')),
  STORAGE_DIR: opt(z.string().default(path.join(repoRoot, '.data', 'storage'))),

  WORKER_CONCURRENCY: opt(z.coerce.number().int().min(1).max(8).default(2)),
  JOB_MAX_ATTEMPTS: opt(z.coerce.number().int().min(1).max(10).default(4)),
  LOG_LEVEL: opt(z.string().default('info')),
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
  throw new Error(`Invalid environment configuration:\n${lines}`);
}
const env = parsed.data;

if (env.NODE_ENV === 'production' && !env.JWT_SECRET) {
  throw new Error('JWT_SECRET is required in production');
}
// The mock provider produces placeholder output for automated tests. It must never be able to
// stand in for real AI evaluation in a running application (audit A6).
if (env.AI_PROVIDER === 'mock' && env.NODE_ENV !== 'test') {
  throw new Error('AI_PROVIDER=mock is only allowed when NODE_ENV=test');
}
// Without a key the app still runs: handwriting is read by the HTR service, and every answer is
// routed to the teacher for manual marking with a clear "AI grading not configured" reason.
if (env.AI_PROVIDER === 'gemini' && !env.GEMINI_API_KEY && env.NODE_ENV !== 'test') {
  console.warn('[config] GEMINI_API_KEY is not set: AI grading is disabled; answers will be routed to manual marking.');
}

export const config = {
  env: env.NODE_ENV,
  isProd: env.NODE_ENV === 'production',
  isTest: env.NODE_ENV === 'test',
  port: env.PORT,
  clientOrigin: env.CLIENT_ORIGIN,
  mongoUri: env.MONGODB_URI,
  jwtSecret: env.JWT_SECRET ?? 'insecure-development-only-secret-do-not-use',
  ai: {
    provider: env.AI_PROVIDER,
    geminiApiKey: env.GEMINI_API_KEY ?? '',
    extractionModels: env.GEMINI_EXTRACTION_MODELS,
    gradingModels: env.GEMINI_GRADING_MODELS,
    secondReadModels: env.GEMINI_SECOND_READ_MODELS,
    requestsPerMinute: env.AI_REQUESTS_PER_MINUTE,
    timeoutMs: env.AI_TIMEOUT_MS,
  },
  grading: {
    runs: env.GRADING_RUNS,
    secondRead: env.SECOND_READ,
    questionsPerCall: env.GRADING_QUESTIONS_PER_CALL,
    concurrency: env.GRADING_CONCURRENCY,
  },
  htr: {
    engine: env.TRANSCRIPTION_ENGINE,
    serviceUrl: env.HTR_SERVICE_URL.replace(/\/$/, ''),
    token: env.HTR_SERVICE_TOKEN ?? '',
    illegibleBelow: env.HTR_ILLEGIBLE_BELOW,
    minInkCoverage: env.HTR_MIN_INK_COVERAGE,
    timeoutMs: env.HTR_TIMEOUT_MS,
    workDir: env.HTR_WORK_DIR,
    releaseDir: env.HTR_RELEASE_DIR,
    modelDir: env.HTR_MODEL_DIR,
    fastModelDir: env.HTR_FAST_MODEL_DIR,
    fallbackToVision: env.HTR_FALLBACK_TO_VISION,
  },
  memory: {
    // Off in automated tests unless a test injects an embedder (no model download in CI).
    enabled: env.NODE_ENV === 'test' ? process.env.GRADING_MEMORY === 'true' : env.GRADING_MEMORY,
    embeddingModel: env.EMBEDDING_MODEL,
    cacheDir: env.EMBEDDING_CACHE_DIR,
    store: env.VECTOR_STORE,
    atlasIndex: env.ATLAS_VECTOR_INDEX,
    topK: env.MEMORY_TOP_K,
  },
  storage: { driver: env.STORAGE_DRIVER, dir: env.STORAGE_DIR },
  worker: { concurrency: env.WORKER_CONCURRENCY, maxAttempts: env.JOB_MAX_ATTEMPTS },
  logLevel: env.LOG_LEVEL,
  paths: {
    repoRoot,
    tmpDir: path.join(repoRoot, '.data', 'tmp'),
    clientDist: path.join(repoRoot, 'client', 'dist'),
  },
} as const;

export type AppConfig = typeof config;
