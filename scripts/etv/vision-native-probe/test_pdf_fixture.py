"""Known synthetic outputs exercise the reader oracle, NOT production OCR."""
import tempfile
import unittest
from pathlib import Path

import pymupdf as pdf

from pdf_fixture import (A, B, FONT_SIZE, assert_all_pages_candidate,
                         assert_b_only_candidate, create_fixture)


def _known_layer(page: pdf.Page, marker, baseline=None, *, visible=False) -> None:
    """Hand-authored positive/negative fixture writer (not a Vision implementation)."""
    x, y = baseline or marker.baseline
    if page.rotation == 90:
        # Independent explicit fixture formula for B's 500x300 displayed page only.
        # Clockwise display rotation maps unrotated local (u,v) to (500-v,u).
        point, rotation = (y, 500 - x), 90
    else:
        point, rotation = (x, y), 0
    page.insert_text(point, marker.text, fontname=marker.font, fontsize=FONT_SIZE,
                     rotate=rotation, render_mode=0 if visible else 3)


class SyntheticPdfOracleTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="faropdf-vision-pdf-")
        self.addCleanup(self.directory.cleanup)
        self.fixture = create_fixture(Path(self.directory.name))

    def write_candidate(self, mode="correct"):
        with pdf.open(self.fixture.source) as document:
            a, b = document[0], document[1]
            if mode != "no-layer":
                for index, marker in enumerate(B):
                    if mode == "missing" and index == 1:
                        continue
                    position = B[1-index].baseline if mode == "wrong-corner" else None
                    # Move the first marker to the other corner, leaving enough room.
                    if mode == "wrong-corner" and index == 0:
                        position = (330, 255)
                    _known_layer(b, marker, position, visible=mode == "visible")
                if mode == "duplicate":
                    _known_layer(b, B[0], (30, 110))
                if mode == "untargeted":
                    _known_layer(a, A[0])
                if mode == "wrong-rotation":
                    b.set_rotation(0)
                if mode == "wrong-crop":
                    b.set_cropbox(pdf.Rect(48, 63, 348, 563))
                if mode == "raster-change":
                    a.draw_rect(pdf.Rect(180, 120, 200, 140), color=(0, 0, 0), fill=(0, 0, 0))
                if mode == "page-drop":
                    document.delete_page(0)
            with self.fixture.candidate.open("xb") as stream:
                stream.write(document.tobytes(garbage=3, deflate=True))

    def write_all_pages_candidate(self, mode="correct"):
        with pdf.open(self.fixture.source) as document:
            a, b = document[0], document[1]
            for marker in B:
                _known_layer(b, marker)
            for index, marker in enumerate(A):
                if mode == "missing-a" and index == 1:
                    continue
                position = (275, 255) if mode == "wrong-corner-a" and index == 0 else None
                _known_layer(a, marker, position)
            if mode == "duplicate-a":
                _known_layer(a, A[0], (30, 110))
            with self.fixture.candidate.open("xb") as stream:
                stream.write(document.tobytes(garbage=3, deflate=True))

    def test_all_pages_positive(self):
        self.write_all_pages_candidate()
        assert_all_pages_candidate(self.fixture)

    def test_all_pages_rejected_by_b_only_oracle(self):
        self.write_all_pages_candidate()
        with self.assertRaisesRegex(AssertionError, "untargeted page A"):
            assert_b_only_candidate(self.fixture)

    def test_b_only_rejected_by_all_pages_oracle(self):
        self.write_candidate()
        with self.assertRaisesRegex(AssertionError, "A must contain both exact markers"):
            assert_all_pages_candidate(self.fixture)

    def test_all_pages_missing_a_marker(self):
        self.write_all_pages_candidate("missing-a")
        with self.assertRaisesRegex(AssertionError, "A must contain both exact markers"):
            assert_all_pages_candidate(self.fixture)

    def test_all_pages_duplicate_a_marker(self):
        self.write_all_pages_candidate("duplicate-a")
        with self.assertRaisesRegex(AssertionError, "A must contain both exact markers"):
            assert_all_pages_candidate(self.fixture)

    def test_all_pages_wrong_a_corner(self):
        self.write_all_pages_candidate("wrong-corner-a")
        with self.assertRaisesRegex(AssertionError, "authored location on A"):
            assert_all_pages_candidate(self.fixture)

    def test_known_correct_reference(self):
        self.write_candidate()
        assert_b_only_candidate(self.fixture)

    def test_no_layer(self):
        self.write_candidate("no-layer")
        with self.assertRaisesRegex(AssertionError, "both exact markers"):
            assert_b_only_candidate(self.fixture)

    def test_missing_marker(self):
        self.write_candidate("missing")
        with self.assertRaisesRegex(AssertionError, "both exact markers"):
            assert_b_only_candidate(self.fixture)

    def test_duplicate_marker(self):
        self.write_candidate("duplicate")
        with self.assertRaisesRegex(AssertionError, "both exact markers"):
            assert_b_only_candidate(self.fixture)

    def test_wrong_corner(self):
        self.write_candidate("wrong-corner")
        with self.assertRaisesRegex(AssertionError, "authored location"):
            assert_b_only_candidate(self.fixture)

    def test_untargeted_page(self):
        self.write_candidate("untargeted")
        with self.assertRaisesRegex(AssertionError, "untargeted page"):
            assert_b_only_candidate(self.fixture)

    def test_visible_text_changes_raster(self):
        self.write_candidate("visible")
        with self.assertRaisesRegex(AssertionError, "raster changed"):
            assert_b_only_candidate(self.fixture)

    def test_raster_change(self):
        self.write_candidate("raster-change")
        with self.assertRaisesRegex(AssertionError, "raster changed"):
            assert_b_only_candidate(self.fixture)

    def test_wrong_rotation(self):
        self.write_candidate("wrong-rotation")
        with self.assertRaisesRegex(AssertionError, "boxes or rotation"):
            assert_b_only_candidate(self.fixture)

    def test_wrong_crop(self):
        self.write_candidate("wrong-crop")
        with self.assertRaisesRegex(AssertionError, "boxes or rotation"):
            assert_b_only_candidate(self.fixture)

    def test_missing_page(self):
        self.write_candidate("page-drop")
        with self.assertRaisesRegex(AssertionError, "page count"):
            assert_b_only_candidate(self.fixture)

    def test_source_changed(self):
        self.write_candidate()
        with self.fixture.source.open("ab") as stream:
            stream.write(b"\n% synthetic change\n")
        with self.assertRaisesRegex(AssertionError, "source bytes changed"):
            assert_b_only_candidate(self.fixture)

    def test_same_path_alias(self):
        self.fixture.candidate.hardlink_to(self.fixture.source)
        with self.assertRaisesRegex(AssertionError, "aliases source"):
            assert_b_only_candidate(self.fixture)


if __name__ == "__main__":
    unittest.main()
