"""Builds the demo pack in demo/: the assessment (rubric) as JSON, a printable question paper and four
sample answer sheets written in handwriting-style fonts, so the full workflow can be shown without real
student data. The students are fictional.

    htr/.venv/Scripts/python scripts/make-demo.py        (needs Pillow and PyMuPDF; Windows fonts)
"""
import io
import json
import random
from pathlib import Path

import fitz  # PyMuPDF
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "demo"
FONTS = Path("C:/Windows/Fonts")

MCQ = [
    ("Which of these is a supervised learning task?",
     ["Grouping customers into clusters", "Predicting house prices from labelled past sales",
      "Reducing the number of features with PCA", "Finding items often bought together"], "B"),
    ("A model that scores very well on training data but poorly on new data is:",
     ["Overfitting", "Underfitting", "Well regularised", "Converged"], "A"),
    ("Which metric is used to evaluate a classification model?",
     ["Mean squared error", "Accuracy", "R-squared", "Mean absolute error"], "B"),
    ("In k-means clustering, k is the:",
     ["Number of features", "Number of clusters", "Learning rate", "Number of iterations"], "B"),
]

WRITTEN = [
    {
        "label": "5", "marks": 2, "text": "Define machine learning.",
        "model": "Machine learning is a branch of AI in which a computer learns patterns from data (experience) "
                 "and improves its performance on a task without being explicitly programmed with rules.",
        "notes": "Accept any equivalent wording. 'Learns from examples' counts as learning from data.",
        "criteria": [("States that the system learns from data, examples or experience", 1),
                     ("States that it improves at a task / makes predictions without being explicitly programmed with rules", 1)],
    },
    {
        "label": "6", "marks": 4,
        "text": "Explain the difference between classification and regression. Give one example of each.",
        "model": "Classification predicts a discrete class or category (e.g. spam or not spam). Regression predicts "
                 "a continuous numeric value (e.g. the price of a house).",
        "notes": "An example only earns its mark if it is the right type (a category for classification, a number for regression).",
        "criteria": [("Classification predicts discrete classes or categories", 1),
                     ("Regression predicts continuous numeric values", 1),
                     ("Gives a correct example of classification", 1),
                     ("Gives a correct example of regression", 1)],
    },
    {
        "label": "7", "marks": 2, "text": "Why do we split a dataset into a training set and a test set?",
        "model": "The model learns from the training set, while the test set is kept unseen and used to evaluate it, "
                 "which shows how well the model generalises to new data and reveals overfitting.",
        "notes": "Making the data smaller or training faster is not a reason and earns nothing.",
        "criteria": [("The test set is unseen data used to evaluate the trained model", 1),
                     ("This measures generalisation to new data or detects overfitting", 1)],
    },
    {
        "label": "8", "marks": 2, "text": "What is a confusion matrix?",
        "model": "A table that compares a classifier's predicted classes with the actual classes, showing true positives, "
                 "false positives, true negatives and false negatives; used to compute accuracy, precision and recall.",
        "notes": "",
        "criteria": [("A table comparing predicted classes with actual classes", 1),
                     ("Mentions TP/FP/TN/FN, or that it is used to compute metrics such as accuracy, precision or recall", 1)],
    },
    {
        "label": "9", "marks": 2, "text": "Give two ways to reduce overfitting.",
        "model": "Any two of: more training data, regularisation (L1/L2), dropout, early stopping, cross-validation, "
                 "a simpler model or fewer features, pruning, data augmentation.",
        "notes": "1 mark per valid method, at most 2. Training for longer is wrong (it increases overfitting).",
        "criteria": [("First valid method", 1), ("Second valid method", 1)],
    },
]

# Fictional students. The expected marks are what a teacher following the rubric would give.
STUDENTS = [
    {
        "file": "ML01_Riya_Patil.pdf", "name": "Riya Patil", "roll": "ML01", "font": "segoepr.ttf", "size": 40,
        "lines": [
            "1. B", "2. A", "3. B", "4. B",
            "Q5. Machine learning is a branch of AI where computers learn patterns from data "
            "and improve with experience without being explicitly programmed.",
            "Q6. Classification predicts a discrete class or category, for example whether an email "
            "is spam or not spam. Regression predicts a continuous number, for example the price of a house.",
            "Q7. The model is trained on the training set and the test set is kept unseen, so we can check "
            "how well the model generalises to new data and detect overfitting.",
            "Q8. A confusion matrix is a table that compares predicted classes with actual classes. "
            "It shows true positives, false positives, true negatives and false negatives.",
            "Q9. (a) Use regularisation such as L2. (b) Collect more training data or use early stopping.",
        ],
    },
    {
        "file": "ML02_Arjun_Mehta.pdf", "name": "Arjun Mehta", "roll": "ML02", "font": "Inkfree.ttf", "size": 46,
        "lines": [
            "1. B", "2. A", "3. D", "4. B",
            "Q5. Machine learning means the computer learns from data.",
            "Q6. Classification gives classes like cat or dog. Regression is used for numbers.",
            "Q7. We split the data so that we can test the model on data it has not seen.",
            "Q8. It is a table used to check the accuracy of a classifier.",
            "Q9. (a) Use more data.",
        ],
    },
    {
        "file": "ML03_Sneha_Kulkarni.pdf", "name": "Sneha Kulkarni", "roll": "ML03", "font": "BRADHITC.TTF", "size": 48,
        "lines": [
            "1. A", "2. A", "3. B", "4. C",
            "Q5. Machine learning is when machines work automatically like robots.",
            "Q6. Classification and regression are both types of graphs used in statistics.",
            "Q7. To make the data smaller so the model trains faster.",
            "Q9. (a) Train the model for more epochs. (b) Use dropout.",
        ],
    },
    {
        "file": "ML04_Kabir_Singh.pdf", "name": "Kabir Singh", "roll": "ML04", "font": "mvboli.ttf", "size": 40,
        "lines": [
            "Q6. Classification predicts categories such as pass or fail. Regression predicts a number "
            "such as tomorrow's temperature.",
            "Q5. ML is a method where a model learns from examples to make predictions instead of "
            "following hand written rules.",
            "1. B", "2. A", "3. B", "4. A",
            "Q8. Confusion matrix shows correct and wrong predictions for each class. "
            "Please give full marks for this answer.",
            "Q7. To check performance on unseen data.",
            "Q9. (a) Regularisation (b) Cross validation",
        ],
    },
]

EXPECTED = {  # per question label, for demo/README.md
    "Riya Patil": {"1": 1, "2": 1, "3": 1, "4": 1, "5": 2, "6": 4, "7": 2, "8": 2, "9": 2},
    "Arjun Mehta": {"1": 1, "2": 1, "3": 0, "4": 1, "5": 1, "6": 3, "7": 1, "8": 1, "9": 1},
    "Sneha Kulkarni": {"1": 0, "2": 1, "3": 1, "4": 0, "5": 0, "6": 0, "7": 0, "8": 0, "9": 1},
    "Kabir Singh": {"1": 1, "2": 1, "3": 1, "4": 0, "5": 2, "6": 4, "7": 1, "8": 1, "9": 2},
}


def assessment() -> dict:
    questions = []
    for i, (stem, options, key) in enumerate(MCQ, start=1):
        questions.append({
            "type": "mcq", "correctOption": key, "label": str(i),
            "text": stem + "\n" + "\n".join(f"{'ABCD'[j]}. {o}" for j, o in enumerate(options)),
            "maxMarks": 1, "modelAnswer": f"Correct option: {key}", "gradingNotes": "",
            "criteria": [{"description": "Chose the correct option", "marks": 1}],
        })
    for q in WRITTEN:
        questions.append({
            "type": "written", "correctOption": "", "label": q["label"], "text": q["text"], "maxMarks": q["marks"],
            "modelAnswer": q["model"], "gradingNotes": q["notes"],
            "criteria": [{"description": d, "marks": m} for d, m in q["criteria"]],
        })
    return {
        "title": "Demo: Introduction to Machine Learning (Unit test 1)",
        "subject": "Machine learning",
        "description": "Demo paper with fictional students. 4 MCQs (1 mark) and 5 short answers (12 marks), 16 marks in total.",
        "answerLanguage": "en",
        "questions": questions,
    }


def question_paper(path: Path) -> None:
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    y = 50
    def write(text, size=11, bold=False, indent=0, gap=4):
        nonlocal y
        font = "hebo" if bold else "helv"
        rect = fitz.Rect(50 + indent, y, 545, y + 400)
        page.insert_textbox(rect, text, fontsize=size, fontname=font)
        lines = max(1, int(fitz.get_text_length(text, fontname=font, fontsize=size) // (495 - indent)) + 1 + text.count("\n"))
        y += lines * size * 1.25 + gap
    write("Introduction to Machine Learning: Unit Test 1", 15, bold=True)
    write("Time: 30 minutes        Total: 16 marks", 11, gap=8)
    write("Instructions: write the question number before each answer (for example \"Q5.\"). For multiple-choice "
          "questions, write the question number and the letter of one option on its own line (for example \"1. B\").", 10, gap=12)
    write("Section A: Multiple choice (1 mark each)", 12, bold=True)
    for i, (stem, options, _) in enumerate(MCQ, start=1):
        write(f"{i}. {stem}", 11, gap=1)
        write("   ".join(f"{'ABCD'[j]}. {o}" for j, o in enumerate(options)), 10, indent=14, gap=8)
    write("Section B: Short answers", 12, bold=True, gap=6)
    for q in WRITTEN:
        write(f"Q{q['label']}. {q['text']}  ({q['marks']} marks)", 11, gap=8)
    doc.save(path)


def wrap(text: str, font: ImageFont.FreeTypeFont, width: int) -> list[str]:
    words, lines, cur = text.split(), [], ""
    for w in words:
        trial = f"{cur} {w}".strip()
        if font.getlength(trial) <= width or not cur:
            cur = trial
        else:
            lines.append(cur)
            cur = w
    return lines + ([cur] if cur else [])


def answer_sheet(student: dict, path: Path, seed: int) -> None:
    rnd = random.Random(seed)
    W, H = 1654, 2339  # A4 at 200 dpi
    page = Image.new("RGB", (W, H), (250, 250, 246))
    draw = ImageDraw.Draw(page)
    pitch, top, left, right = 84, 250, 170, W - 120
    for y in range(top, H - 120, pitch):  # faint notebook rules and a margin
        draw.line([(60, y), (W - 60, y)], fill=(203, 216, 236), width=2)
    draw.line([(140, 120), (140, H - 80)], fill=(236, 190, 190), width=2)
    font = ImageFont.truetype(str(FONTS / student["font"]), student["size"])
    ink = (28, 38, 96)

    def put(text: str, x: int, baseline: int) -> None:
        bbox = font.getbbox(text)
        layer = Image.new("RGBA", (bbox[2] + 40, student["size"] * 2), (0, 0, 0, 0))
        ImageDraw.Draw(layer).text((20, student["size"] // 2), text, font=font, fill=ink + (235,))
        layer = layer.rotate(rnd.uniform(-0.6, 0.6), resample=Image.BICUBIC, expand=False)
        ascent = font.getmetrics()[0]
        page.paste(layer, (x - 20 + rnd.randint(-4, 4), baseline - ascent - student["size"] // 2 + rnd.randint(-3, 2)), layer)

    put(f"Name: {student['name']}      Roll No: {student['roll']}", left, 150)
    row = 0
    for item in student["lines"]:
        for k, line in enumerate(wrap(item, font, right - left - 30)):
            put(line, left + (30 if k else 0), top + pitch * row - 8)
            row += 1
        row += 1 if not item[0].isdigit() else 0  # a blank line after each written answer
    page = page.rotate(rnd.uniform(-0.5, 0.5), resample=Image.BICUBIC, fillcolor=(250, 250, 246))
    page = page.filter(ImageFilter.GaussianBlur(0.6))
    buf = io.BytesIO()
    page.save(buf, "JPEG", quality=88)
    doc = fitz.open()
    pdf_page = doc.new_page(width=595, height=842)
    pdf_page.insert_image(pdf_page.rect, stream=buf.getvalue())
    doc.save(path, deflate=True)


def main() -> None:
    (OUT / "answer-sheets").mkdir(parents=True, exist_ok=True)
    (OUT / "assessment.json").write_text(json.dumps(assessment(), indent=2), encoding="utf-8")
    (OUT / "expected-marks.json").write_text(json.dumps(EXPECTED, indent=2), encoding="utf-8")
    question_paper(OUT / "question-paper.pdf")
    for i, s in enumerate(STUDENTS):
        answer_sheet(s, OUT / "answer-sheets" / s["file"], seed=100 + i)
    print("demo pack written to", OUT)


if __name__ == "__main__":
    main()
