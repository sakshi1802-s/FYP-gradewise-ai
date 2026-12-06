"""Which free-decoded short lines are re-read as MCQ answers by constrained decoding."""
from gradewise_htr.service import mcq_line_numbers

N = [1, 2, 3, 4]


def test_accepts_answer_lines_with_misread_punctuation():
    assert mcq_line_numbers("2. A", N) == [2]
    assert mcq_line_numbers("2'a", N) == [2]  # the full stop read as an apostrophe
    assert mcq_line_numbers("2' a", N) == [2]
    assert mcq_line_numbers("Q3. B", N) == [3]  # the student wrote a question marker


def test_accepts_an_option_letter_run_into_the_number():
    assert mcq_line_numbers("3nd", N) == [3]  # "3. D"
    assert mcq_line_numbers("4c.c.", N) == [4]  # "4. C"


def test_a_misread_number_lets_the_image_choose():
    assert mcq_line_numbers("s. B", N) == N


def test_rejects_lines_that_are_not_mcq_answers():
    assert mcq_line_numbers("7. B", N) is None  # not an MCQ question number
    assert mcq_line_numbers("Q5. Machine learning", N) is None
    assert mcq_line_numbers("Machine learning is", N) is None
    assert mcq_line_numbers("AB", N) is None
    assert mcq_line_numbers("2/6", N) is None  # a mark written on the page
    assert mcq_line_numbers("141. B", N) is None  # an all-digit number must be an MCQ number
