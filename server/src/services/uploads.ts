import { createHash } from 'node:crypto';
import path from 'node:path';
import { type PageRef, UPLOAD_LIMITS } from '@gradewise/shared';
import { PDFDocument } from 'pdf-lib';

export interface ValidatedFile {
  originalName: string;
  mimeType: (typeof UPLOAD_LIMITS.acceptedMimeTypes)[number];
  size: number;
  sha256: string;
  pageCount: number;
  data: Buffer;
}
export type ValidationResult = { ok: true; file: ValidatedFile } | { ok: false; reason: string };

/** Identify the real file type from its first bytes — the browser-supplied type is not trusted. */
export function sniffMimeType(data: Buffer): ValidatedFile['mimeType'] | null {
  if (data.length < 12) return null;
  if (data.subarray(0, 1024).includes('%PDF-')) return 'application/pdf';
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

/** Display-safe version of a client-supplied filename (never used as a storage path). */
export function cleanFileName(raw: string): string {
  // multer decodes names as latin1; recover UTF-8 names.
  const decoded = /[^\u0000-ÿ]/.test(raw) ? raw : Buffer.from(raw, 'latin1').toString('utf8');
  const base = path.basename(decoded.replace(/\\/g, '/'));
  // eslint-disable-next-line no-control-regex
  return base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200) || 'file';
}

export async function validateUpload(rawName: string, data: Buffer): Promise<ValidationResult> {
  const originalName = cleanFileName(rawName);
  if (data.byteLength === 0) return { ok: false, reason: 'The file is empty' };
  if (data.byteLength > UPLOAD_LIMITS.maxFileBytes) return { ok: false, reason: 'Larger than the 20 MB limit' };
  const ext = path.extname(originalName).toLowerCase();
  if (!(UPLOAD_LIMITS.acceptedExtensions as readonly string[]).includes(ext)) {
    return { ok: false, reason: 'Unsupported file type. Upload a PDF, JPG, PNG or WebP.' };
  }
  const mimeType = sniffMimeType(data);
  if (!mimeType) return { ok: false, reason: 'The file content is not a valid PDF or image' };
  const extOk = mimeType === 'application/pdf' ? ext === '.pdf' : mimeType === 'image/jpeg' ? ext === '.jpg' || ext === '.jpeg' : ext === `.${mimeType.split('/')[1]}`;
  if (!extOk) return { ok: false, reason: 'The file extension does not match its content' };

  let pageCount = 1;
  if (mimeType === 'application/pdf') {
    try {
      const pdf = await PDFDocument.load(data, { updateMetadata: false });
      pageCount = pdf.getPageCount();
    } catch (err) {
      const encrypted = /encrypt/i.test(err instanceof Error ? err.message : '');
      return { ok: false, reason: encrypted ? 'The PDF is password-protected' : 'The PDF is damaged and could not be opened' };
    }
    if (pageCount === 0) return { ok: false, reason: 'The PDF has no pages' };
  }
  if (pageCount > UPLOAD_LIMITS.maxPagesPerSubmission) {
    return { ok: false, reason: `More than ${UPLOAD_LIMITS.maxPagesPerSubmission} pages. Upload one student's paper per file.` };
  }
  return {
    ok: true,
    file: { originalName, mimeType, size: data.byteLength, sha256: createHash('sha256').update(data).digest('hex'), pageCount, data },
  };
}

/** Submission-wide page numbering across one or more files. */
export function buildPageMap(files: { pageCount: number }[]): PageRef[] {
  const pages: PageRef[] = [];
  files.forEach((f, fileIndex) => {
    for (let p = 1; p <= f.pageCount; p += 1) pages.push({ page: pages.length + 1, fileIndex, pageInFile: p });
  });
  return pages;
}

const NOISE = /^(scan|scanned|img|image|page|pg|doc|document|answer|answers|sheet|paper|copy|final|new|untitled|camscanner|adobe|whatsapp|\d{1,2})$/i;

/**
 * Provisional student identity from a filename such as "21CS045_Asha_Rao.pdf".
 * A token containing a digit and at least 3 characters is taken as the ID;
 * remaining alphabetic tokens form the name. Returns empty strings when the
 * name carries no identity (e.g. "scan_003.pdf") — nothing is guessed.
 */
export function identityFromFileName(fileName: string): { studentName: string; studentId: string } {
  const base = path.basename(fileName, path.extname(fileName));
  const tokens = base.split(/[\s_\-.,()]+/).filter(Boolean);
  let studentId = '';
  const nameParts: string[] = [];
  // "scan_003" or "IMG_2041" are scanner counters, not roll numbers.
  const looksLikeScannerName = tokens.some((t) => NOISE.test(t) && !/^\d+$/.test(t));
  const isIdToken = (t: string) =>
    /\d/.test(t) && t.length >= 3 && /^[a-z0-9]+$/i.test(t) && !/^(img|scan|page|pg)\d+$/i.test(t) && (/[a-z]/i.test(t) || (t.length >= 4 && !looksLikeScannerName));
  for (const t of tokens) {
    if (!studentId && isIdToken(t)) {
      studentId = t.toUpperCase();
    } else if (/^\p{L}{2,}$/u.test(t) && !NOISE.test(t)) {
      nameParts.push(t.charAt(0).toUpperCase() + t.slice(1).toLowerCase());
    } else if (/^\d{1,3}$/.test(t) && nameParts.length > 0) {
      // "Student_12.pdf": a short number right after a name tells students apart ("Student 12").
      nameParts.push(t);
    }
  }
  return { studentName: nameParts.join(' ').slice(0, 120), studentId: studentId.slice(0, 60) };
}

export const extensionFor = (mimeType: string): string =>
  mimeType === 'application/pdf' ? 'pdf' : mimeType === 'image/jpeg' ? 'jpg' : (mimeType.split('/')[1] ?? 'bin');
