"""TrOCR line recogniser with per-line confidence signals (CPU-friendly).

Confidence signals returned per line (UNCALIBRATED until fitted on held-out
human-verified lines; see calibrate.py):
- mean_logprob: mean log-probability of the emitted tokens (incl. EOS)
- min_prob:     probability of the least likely emitted token
"""
from __future__ import annotations

import hashlib
import json
import time
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from transformers import TrOCRProcessor, VisionEncoderDecoderModel

DEFAULT_MODEL = "microsoft/trocr-small-handwritten"


def model_version(path_or_name: str) -> str:
    p = Path(path_or_name)
    meta = p / "gradewise_model.json"
    if meta.exists():
        return json.loads(meta.read_text())["version"]
    return path_or_name.replace("/", "__")


class Recognizer:
    def __init__(self, model: str = DEFAULT_MODEL, num_beams: int = 1, max_new_tokens: int = 96,
                 threads: int | None = None, quantize: bool = False, half: bool = False):
        if threads:
            torch.set_num_threads(threads)
        self.name = model
        self.version = model_version(model)
        self.processor = TrOCRProcessor.from_pretrained(model)
        self.model = VisionEncoderDecoderModel.from_pretrained(model).eval()
        # GPU when available (Colab/Kaggle); int8 dynamic quantisation is CPU-only.
        self.device = torch.device("cuda" if torch.cuda.is_available() and not quantize else "cpu")
        self.model.to(self.device)
        if half:
            # fp16 weights and activations: GPU only. Changes outputs slightly; measure CER before using it.
            if self.device.type != "cuda":
                raise ValueError("half precision needs a CUDA GPU")
            self.model.half()
            self.version += "+fp16"
        if quantize:
            # Dynamic int8 quantisation of Linear layers: smaller and usually faster on CPU.
            # Accuracy must be re-measured (evaluate.py --quantize) before deploying it.
            self.model = torch.ao.quantization.quantize_dynamic(self.model, {torch.nn.Linear}, dtype=torch.qint8)
            self.version += "+int8"
        self.num_beams = num_beams
        self.max_new_tokens = max_new_tokens
        self.pad_id = self.model.generation_config.pad_token_id
        if self.pad_id is None:
            self.pad_id = self.processor.tokenizer.pad_token_id

    @staticmethod
    def to_pil(img: np.ndarray | Image.Image) -> Image.Image:
        if isinstance(img, Image.Image):
            return img.convert("RGB")
        if img.ndim == 2:
            return Image.fromarray(img).convert("RGB")
        return Image.fromarray(img[:, :, :3])

    @staticmethod
    def _aspect(img) -> float:
        if isinstance(img, Image.Image):
            return img.width / max(img.height, 1)
        return img.shape[1] / max(img.shape[0], 1)

    @torch.inference_mode()
    def recognize(self, images: list, batch_size: int = 8) -> list[dict]:
        """Greedy/beam decoding in batches of lines with similar aspect ratio (a proxy for text
        length), so short lines do not wait for long ones. Results are returned in input order and
        are the same as decoding each line on its own."""
        order = sorted(range(len(images)), key=lambda i: self._aspect(images[i]))
        by_pos: dict[int, dict] = {}
        for s in range(0, len(order), batch_size):
            idx = order[s:s + batch_size]
            batch = [self.to_pil(images[i]) for i in idx]
            t0 = time.perf_counter()
            pv = self.processor(images=batch, return_tensors="pt").pixel_values.to(self.device, dtype=self.model.dtype)
            out = self.model.generate(pv, num_beams=self.num_beams, max_new_tokens=self.max_new_tokens,
                                      output_scores=True, return_dict_in_generate=True,
                                      early_stopping=self.num_beams > 1)
            texts = self.processor.batch_decode(out.sequences, skip_special_tokens=True)
            # Confidence features in fp32 even for an fp16 model (a no-op for the fp32 production model).
            scores = self.model.compute_transition_scores(
                out.sequences, tuple(s.float() for s in out.scores), getattr(out, "beam_indices", None),
                normalize_logits=True)
            gen = out.sequences[:, 1:]
            dt = (time.perf_counter() - t0) / len(batch)
            for i, text in enumerate(texts):
                lp = scores[i][: gen.shape[1]]
                mask = (gen[i] != self.pad_id) & torch.isfinite(lp)
                vals = lp[mask]
                mean_lp = float(vals.mean()) if vals.numel() else float("-inf")
                min_p = float(vals.exp().min()) if vals.numel() else 0.0
                by_pos[idx[i]] = {"text": text.strip(), "mean_logprob": mean_lp, "min_prob": min_p,
                                  "tokens": int(vals.numel()), "seconds": dt}
        return [by_pos[i] for i in range(len(images))]

    @torch.inference_mode()
    def score_candidates(self, image, candidates: list[str], chunk: int = 64) -> list[float]:
        """Total log-probability the model gives each candidate transcription of ONE line image
        (teacher-forced decoding, laid out exactly like generation: decoder start, tokens, EOS).
        Used to choose among a closed set of valid readings, e.g. "7. A" .. "7. D" for an MCQ line."""
        from transformers.modeling_outputs import BaseModelOutput

        pv = self.processor(images=[self.to_pil(image)], return_tensors="pt").pixel_values.to(self.device, dtype=self.model.dtype)
        enc = self.model.encoder(pixel_values=pv).last_hidden_state
        tok = self.processor.tokenizer
        eos = tok.eos_token_id
        start = self.model.generation_config.decoder_start_token_id
        seqs = [tok(c, add_special_tokens=False).input_ids + [eos] for c in candidates]
        totals: list[float] = []
        for b in range(0, len(seqs), chunk):
            part = seqs[b:b + chunk]
            width = max(map(len, part))
            labels = torch.full((len(part), width), -100, dtype=torch.long)
            dec_in = torch.full((len(part), width), self.pad_id, dtype=torch.long)
            for i, ids in enumerate(part):
                labels[i, :len(ids)] = torch.tensor(ids)
                dec_in[i, 0] = start
                dec_in[i, 1:len(ids)] = torch.tensor(ids[:-1])
            mask = (labels != -100).long()
            out = self.model(encoder_outputs=BaseModelOutput(last_hidden_state=enc.expand(len(part), -1, -1)),
                             decoder_input_ids=dec_in.to(self.device), decoder_attention_mask=mask.to(self.device))
            logp = out.logits.float().log_softmax(-1)
            lab = labels.to(self.device)
            picked = logp.gather(-1, lab.clamp(min=0).unsqueeze(-1)).squeeze(-1).masked_fill(lab == -100, 0.0)
            totals += picked.sum(-1).tolist()
        return totals


def image_sha(img: np.ndarray) -> str:
    return hashlib.sha1(np.ascontiguousarray(img).tobytes()).hexdigest()[:16]
