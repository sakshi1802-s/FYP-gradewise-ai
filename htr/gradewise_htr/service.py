"""htr-service: CPU inference API used by the GradeWise worker.

    uvicorn gradewise_htr.service:app --host 127.0.0.1 --port 8100

POST /v1/transcribe  (multipart field "file": PDF or image)
  -> { model, calibrated, pages: [ { page, width, height, skewDeg, seconds,
        lines: [ { index, box:[yMin,xMin,yMax,xMax] (0-1000, ORIGINAL page),
                   text, meanLogprob, minProb, confidence, flags } ] } ] }

Environment:
  HTR_MODEL          model dir or hub id (default: models/current if present,
                     else microsoft/trocr-small-handwritten)
  HTR_SERVICE_TOKEN  optional shared secret expected in header X-HTR-Token
  HTR_MAX_MB         upload limit (default 25)
  HTR_QUANTIZE       1 = dynamic int8 quantisation (only if measured not to hurt CER)
  HTR_FAST_MODEL     first-pass model for the cascade (default models/small; "none" disables)
  HTR_CASCADE_THRESHOLD  re-read lines below this fast-model confidence with HTR_MODEL (default 0.8;
                     0.6 was measured only 5% faster on a real CPU paper and changed 7 of 77 lines, so 0.8 stays)
  HTR_DETECTOR_GPU   1 = text detector on a CUDA GPU (needs onnxruntime-gpu); identical line boxes on 60 pages
  HTR_ENHANCE        line-crop cleaning before reading (enhance.py): none (default) | flat | faint |
                     rules | both. Experimental: "flat" made full pages worse (E7). Each model needs a
                     calibration-<mode>.json fitted on crops cleaned the same way.

Speed settings (docs/PERFORMANCE_OPTIMIZATION.md §7). The defaults are the measured-best laptop CPU setup;
none of them changes a reading except HTR_HALF.
  HTR_BATCH_SIZE       lines per recogniser batch (default 8; 16 on a GPU). Output identical at any size in fp32.
  HTR_HALF             1 = fp16 on a CUDA GPU (about 2.8x faster on a T4; GNHK test CER 11.94% -> 11.89%,
                       98.5% of lines identical). Ignored without a GPU.
  HTR_SEGMENT_WORKERS  line finding in N worker processes, ahead of reading (default 1 = in line, as before).
                       Worth it when reading runs on a GPU and the CPU would otherwise wait.
"""
from __future__ import annotations

import asyncio
import json
import math
import os
import re
import threading
import time
from pathlib import Path

import cv2
import numpy as np
import torch
from fastapi import FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from starlette.concurrency import run_in_threadpool

from .enhance import MODES, calibration_file, clean_line
from .pages import load_pages
from .recognize import DEFAULT_MODEL, Recognizer
from .segment import segment_page

HERE = Path(__file__).resolve().parent.parent
_default = HERE / "models" / "current"
MODEL = os.environ.get("HTR_MODEL") or (str(_default) if (_default / "config.json").exists() else DEFAULT_MODEL)
TOKEN = os.environ.get("HTR_SERVICE_TOKEN", "")
QUANTIZE = os.environ.get("HTR_QUANTIZE", "0") == "1"
MAX_BYTES = int(float(os.environ.get("HTR_MAX_MB", "25")) * 1024 * 1024)
# Two-model cascade (chosen on GNHK validation): the fast model reads every line; the main model
# re-reads lines where the fast model's calibrated confidence is below the threshold, and the more
# confident reading wins. Disable with HTR_FAST_MODEL=none.
_fast_default = HERE / "models" / "small"
FAST = os.environ.get("HTR_FAST_MODEL") or (str(_fast_default) if (_fast_default / "config.json").exists() else "")
FAST = "" if FAST.lower() == "none" else FAST
CASCADE_T = float(os.environ.get("HTR_CASCADE_THRESHOLD", "0.8"))
# Off by default (E7): cleaning helped on ground-truth line crops but made full pages read through
# the segmenter significantly worse (GNHK test, 60 pages). Kept for experiments on contributor lines.
ENHANCE = os.environ.get("HTR_ENHANCE") or "none"
if ENHANCE not in MODES:
    raise SystemExit(f"HTR_ENHANCE must be one of {MODES}")
BATCH = int(os.environ.get("HTR_BATCH_SIZE", "8"))
HALF = os.environ.get("HTR_HALF", "0") == "1"
SEGMENT_WORKERS = int(os.environ.get("HTR_SEGMENT_WORKERS", "1"))
if BATCH < 1 or SEGMENT_WORKERS < 1:
    raise SystemExit("HTR_BATCH_SIZE and HTR_SEGMENT_WORKERS must be at least 1")

app = FastAPI(title="GradeWise htr-service", version="0.1.0")
_lock = threading.Lock()
# Pages read so far per open transcribe request (X-Request-Id), so the caller can show progress.
_progress: dict[str, dict] = {}
_REQUEST_ID = re.compile(r"^[A-Za-z0-9-]{8,64}$")
_state: dict = {}


class Calibrator:
    """Maps recogniser signals to P(line is reliable). Fitted by calibrate.py on
    held-out human-verified lines; absent -> uncalibrated geometric-mean prob."""

    def __init__(self, model_dir: str, enhance: str = "none"):
        p = Path(model_dir) / calibration_file(enhance)
        self.cfg = json.loads(p.read_text()) if p.exists() else None

    @property
    def calibrated(self) -> bool:
        return self.cfg is not None

    @property
    def low_threshold(self) -> float:
        return float(self.cfg["lowThreshold"]) if self.cfg else 0.6

    def __call__(self, mean_lp: float, min_p: float, n_chars: int) -> float:
        if not self.cfg:
            return math.exp(mean_lp) if math.isfinite(mean_lp) else 0.0
        feats = {"mean_logprob": mean_lp, "min_prob": min_p, "log_len": math.log1p(n_chars)}
        z = self.cfg["intercept"] + sum(c * feats[f] for c, f in zip(self.cfg["coef"], self.cfg["features"]))
        return 1 / (1 + math.exp(-z))


def _get():
    if "main" not in _state:
        half = HALF and torch.cuda.is_available() and not QUANTIZE
        if HALF and not half:
            print("htr-service: HTR_HALF ignored (needs a CUDA GPU and no HTR_QUANTIZE)", flush=True)
        _state["main"] = (Recognizer(MODEL, quantize=QUANTIZE, half=half), Calibrator(MODEL, ENHANCE))
        same = FAST and Path(FAST).resolve() == Path(MODEL).resolve()
        _state["fast"] = (Recognizer(FAST, quantize=QUANTIZE, half=half), Calibrator(FAST, ENHANCE)) if FAST and not same else None
    return _state["main"], _state["fast"]


def _segment_worker_init(threads: int) -> None:
    """Each line-finding process gets its share of the cores (OpenCV and the ONNX text detector)."""
    from functools import lru_cache
    from rapidocr_onnxruntime import RapidOCR
    from . import segment
    cv2.setNumThreads(threads)
    segment._detector = lru_cache(maxsize=1)(
        lambda: RapidOCR(det_box_thresh=0.4, max_side_len=2600, intra_op_num_threads=threads))


def _segment_pool():
    """Process pool for HTR_SEGMENT_WORKERS > 1 (created on first use), else None."""
    if SEGMENT_WORKERS <= 1:
        return None
    if "seg_pool" not in _state:
        from concurrent.futures import ProcessPoolExecutor
        threads = max(1, (os.cpu_count() or 2) // SEGMENT_WORKERS)
        _state["seg_pool"] = ProcessPoolExecutor(SEGMENT_WORKERS, initializer=_segment_worker_init, initargs=(threads,))
    return _state["seg_pool"]


def model_version() -> str:
    (rm, _), fast = _get()
    v = f"cascade[{fast[0].version}>{rm.version}@{CASCADE_T}]" if fast else rm.version
    return v if ENHANCE == "none" else f"{v}+{ENHANCE}"


def recognise_lines(images: list) -> list[tuple[dict, float, "Calibrator", str]]:
    """(result, calibrated confidence, calibrator used, model version) per line image."""
    (rm, cm), fast = _get()
    images = [clean_line(im, ENHANCE) for im in images]
    conf = lambda cal, r: cal(r["mean_logprob"], r["min_prob"], len(r["text"]))
    if not fast:
        return [(r, conf(cm, r), cm, rm.version) for r in rm.recognize(images, batch_size=BATCH)]
    rf, cf = fast
    out = [(r, conf(cf, r), cf, rf.version) for r in rf.recognize(images, batch_size=BATCH)]
    need = [i for i, o in enumerate(out) if o[1] < CASCADE_T]
    if need:
        for i, r in zip(need, rm.recognize([images[i] for i in need], batch_size=BATCH)):
            c = conf(cm, r)
            if c > out[i][1]:
                out[i] = (r, c, cm, rm.version)
    return out


# ---------------------------------------------------------------- MCQ-constrained decoding
# A multiple-choice answer is a short line: a question number and one option letter ("7. B").
# Free decoding is unreliable on an isolated letter (a stylised D reads as "0" or "3") and on a lone
# number ("5" reads as "s"). When the caller says which questions are MCQs and which options exist,
# such lines are re-read by scoring every valid reading ("7. A" .. "7. D") against the line image with
# the main model and keeping the most likely one. The probability of the winner among the valid
# readings becomes the line's confidence, so a doubtful letter is flagged instead of guessed.
# The full stop after the number is often read as an apostrophe or a quote ("2'a", "1' B"). A slash is not
# accepted: "2/6" is more likely a mark written on the page than an answer.
MCQ_LINE = re.compile(r"^\s*([0-9A-Za-z|]{1,3})\s*([.):,;'\"`‘’“”\-\s]*?)\s*([A-Za-z0-9]{1,2})\s*[.,)'\"]*\s*$")
# Characters a handwritten digit is commonly misread as; a non-digit prefix must use only these.
DIGIT_LIKE = set("0123456789sSiIlLoOzZgqbB|")
MCQ_LOW = float(os.environ.get("HTR_MCQ_LOW", "0.8"))


def mcq_line_numbers(text: str, numbers: list[int]) -> list[int] | None:
    """The MCQ numbers a short free-decoded line may be the answer to, or None when it is not an MCQ answer line."""
    m = MCQ_LINE.match(text)
    if not m:
        return None
    num, sep, _ = m.groups()
    # "Q3. B": the student wrote a question marker; "3n" from "3nd" (3. D) or "4c" from "4c.c." (4. C): the
    # option letter ran into the number. Only the leading number counts, and only if it is an MCQ number.
    lead = re.fullmatch(r"\d{1,3}", num) or re.fullmatch(r"[Qq]?(\d{1,2})[A-Za-z]?", num)
    if lead:
        n = int(lead.group(lead.lastindex or 0))
        return [n] if n in numbers else None  # else: a short line under a written question
    if sep.strip() and set(num) <= DIGIT_LIKE:
        return numbers  # number misread ("s." for 5): let the image choose among the MCQ numbers
    return None


def constrain_mcq(image, text: str, choices: list[str], numbers: list[int]) -> dict | None:
    nums = mcq_line_numbers(text, numbers)
    if not nums:
        return None
    (rm, _), _fast = _get()
    cands = [(n, c) for n in nums for c in choices]
    lps = rm.score_candidates(image, [f"{n} . {c}" for n, c in cands])
    top = max(lps)
    z = sum(math.exp(x - top) for x in lps)
    best = max(range(len(lps)), key=lambda i: lps[i])
    n, c = cands[best]
    p = math.exp(lps[best] - top) / z
    return {"text": f"{n}. {c}", "confidence": round(p, 4), "lowConfidence": p < MCQ_LOW, "freeText": text}


def _to_original(box, skew: float, w: int, h: int) -> list[int]:
    """Deskewed-page [x,y,w,h] -> [yMin,xMin,yMax,xMax] 0-1000 on the original page."""
    x, y, bw, bh = box
    pts = np.array([[x, y], [x + bw, y], [x, y + bh], [x + bw, y + bh]], np.float32)
    if skew:
        m = cv2.getRotationMatrix2D((w / 2, h / 2), -skew, 1.0)
        pts = np.hstack([pts, np.ones((4, 1), np.float32)]) @ m.T
    x0, y0 = pts.min(0); x1, y1 = pts.max(0)
    clamp = lambda v: int(max(0, min(1000, round(v))))
    return [clamp(y0 / h * 1000), clamp(x0 / w * 1000), clamp(y1 / h * 1000), clamp(x1 / w * 1000)]


@app.get("/v1/progress/{rid}")
def progress(rid: str, x_htr_token: str | None = Header(default=None)):
    """Pages read so far for an open transcribe request (404 once it has finished or if unknown)."""
    if TOKEN and x_htr_token != TOKEN:
        raise HTTPException(401, "bad token")
    p = _progress.get(rid)
    if p is None:
        raise HTTPException(404, "unknown request")
    return p


@app.get("/health")
def health():
    (rm, cm), fast = _get()
    return {"status": "ok", "model": model_version(), "calibrated": cm.calibrated and (fast is None or fast[1].calibrated),
            "device": str(rm.device), "batchSize": BATCH, "segmentWorkers": SEGMENT_WORKERS}


def _read_pages(pages, cancelled: threading.Event, report=lambda pages_read, waiting: None, mcq: tuple[list[str], list[int]] | None = None) -> list[dict] | None:
    """Read every page; None if the caller went away (checked before each page), so an
    abandoned request never keeps the recogniser busy while other papers wait.
    `report(pages_read, waiting)` is called while waiting for the lock and after every page."""
    out_pages = []
    report(0, True)
    while not _lock.acquire(timeout=1.0):          # papers are read one at a time
        if cancelled.is_set():
            return None
    report(0, False)
    pool = _segment_pool()
    # With a pool, line finding for later pages runs in other processes while this one reads.
    ahead = [pool.submit(segment_page, pg.rgb) for pg in pages] if pool else None
    try:
        for k, pg in enumerate(pages):
            if cancelled.is_set():
                return None
            t0 = time.perf_counter()
            sp = ahead[k].result() if ahead else segment_page(pg.rgb)
            h, w = sp.rgb.shape[:2]
            results = recognise_lines([ln.image for ln in sp.lines]) if sp.lines else []
            lines = []
            for ln, (r, conf, cal, version) in zip(sp.lines, results):
                line = {
                    "index": ln.index, "box": _to_original(ln.box, sp.skew_deg, w, h), "text": r["text"],
                    "meanLogprob": round(r["mean_logprob"], 4), "minProb": round(r["min_prob"], 4),
                    "confidence": round(conf, 4), "lowConfidence": conf < cal.low_threshold, "flags": list(ln.flags),
                    "model": version,
                }
                fixed = constrain_mcq(ln.image, r["text"], *mcq) if mcq else None
                if fixed:
                    line.update(fixed)
                    line["flags"].append("mcq_constrained")
                    line["model"] = f"{_get()[0][0].version}+mcq"
                lines.append(line)
            out_pages.append({"page": pg.number, "width": w, "height": h, "skewDeg": round(sp.skew_deg, 2),
                              "figures": len(sp.figures), "inkCoverage": sp.ink_coverage, "seconds": round(time.perf_counter() - t0, 2),
                              "lines": lines})
            print(f"transcribe: page {pg.number}/{len(pages)} read in {time.perf_counter() - t0:.0f} s, {len(lines)} lines", flush=True)
            report(len(out_pages), False)
    finally:
        if ahead:
            for f in ahead:
                f.cancel()  # an abandoned request stops queued pages
        _lock.release()
    return out_pages


@app.post("/v1/transcribe")
async def transcribe(request: Request, file: UploadFile = File(...), x_htr_token: str | None = Header(default=None),
                     choices: str | None = Form(default=None), mcq_numbers: str | None = Form(default=None)):
    """Optional MCQ hints: `choices` = "A,B,C,D", `mcq_numbers` = "1,2,...,20" (question numbers of the MCQs)."""
    if TOKEN and x_htr_token != TOKEN:
        raise HTTPException(401, "bad token")
    mcq = None
    if choices and mcq_numbers:
        opts = [c.strip().upper() for c in choices.split(",") if re.fullmatch(r"[A-Za-z]", c.strip())][:8]
        nums = [int(n) for n in mcq_numbers.split(",") if n.strip().isdigit()][:200]
        mcq = (opts, nums) if opts and nums else None
    data = await file.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise HTTPException(413, "file too large")
    try:
        pages = await run_in_threadpool(load_pages, data, file.filename or "upload")
    except Exception as e:  # noqa: BLE001 - report unreadable uploads as a client error
        raise HTTPException(422, f"cannot read document: {e}") from e
    (_, cm), fast = await run_in_threadpool(_get)
    cancelled = threading.Event()

    async def watch_client():
        while not cancelled.is_set():
            if await request.is_disconnected():
                cancelled.set()
                return
            await asyncio.sleep(2)

    rid = request.headers.get("x-request-id", "")
    rid = rid if _REQUEST_ID.match(rid) else ""

    def report(pages_read: int, waiting: bool) -> None:
        if rid:
            _progress[rid] = {"pagesRead": pages_read, "pages": len(pages), "waiting": waiting}

    watcher = asyncio.create_task(watch_client())
    try:
        out_pages = await run_in_threadpool(_read_pages, pages, cancelled, report, mcq)
    finally:
        cancelled.set()
        watcher.cancel()
        _progress.pop(rid, None)
    if out_pages is None:
        print("transcribe: caller disconnected; stopped reading", flush=True)
        raise HTTPException(499, "client closed the request")
    return {"model": model_version(), "calibrated": cm.calibrated and (fast is None or fast[1].calibrated),
            "lowThreshold": cm.low_threshold, "pages": out_pages}
