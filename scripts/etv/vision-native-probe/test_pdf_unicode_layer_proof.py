"""Actual reader proof with synthetic scans only, not actual Vision/native output.

Dependencies are test-only PyMuPDF, FontTools and existing PDF.js/Node. An absent
reader is a failed test, never treated as a provider pass. This test depends on
stage-two pdf_fixture.py. No user runtime installation or prod dependency change.
"""
import hashlib
from io import BytesIO
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

import pymupdf as pdf
from fontTools.ttLib import TTFont

from pdf_fixture import B, assert_b_only_candidate, create_fixture
from pdf_unicode_layer_proof import (ASSET, SUBSET_FONT_NAME, _compact_font, _font_details,
                                     append_known_b_only_layer)


class UnicodeLayerProof(unittest.TestCase):
    # Keep the stage-three full-font feasibility proof intact as a fallback.
    compact = False

    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory(prefix="faropdf-vision-layer-")
        cls.addClassCleanup(cls.directory.cleanup)
        before_warnings = pdf.TOOLS.mupdf_warnings(reset=False)
        cls.fixture = create_fixture(Path(cls.directory.name))
        cls.font = ASSET.read_bytes()
        cls.embedded = _compact_font(cls.font, "".join(m.text for m in B)) if cls.compact else cls.font
        cls.output, cls.font_ref = append_known_b_only_layer(cls.fixture, cls.font, compact=cls.compact)
        if cls.compact and pdf.TOOLS.mupdf_warnings(reset=False) != before_warnings:
            raise AssertionError("compact fixture creation emitted a MuPDF warning")
        # This is a synthetic caller, not product publish/cancel semantics.
        with cls.fixture.candidate.open("xb") as stream:
            stream.write(cls.output)

    def test_pymupdf_actual_exact_marker_geometry_and_visual_oracle(self):
        warnings = pdf.TOOLS.mupdf_warnings(reset=False)
        assert_b_only_candidate(self.fixture)
        if self.compact:
            self.assertEqual(pdf.TOOLS.mupdf_warnings(reset=False), warnings, "compact PyMuPDF reader emitted a warning")
        print(f"PyMuPDF {pdf.__version__}: synthetic reader oracle PASS; source {self.fixture.source.stat().st_size}B, candidate {len(self.output)}B")

    def test_original_content_resources_and_embedded_font_unchanged(self):
        with pdf.open(self.fixture.source) as before, pdf.open(self.fixture.candidate) as after:
            self.assertEqual(len(before), len(after))
            for i in range(2):
                old_page, new_page = before[i], after[i]
                old_contents = old_page.get_contents()
                new_contents = new_page.get_contents()
                self.assertEqual(new_contents[:len(old_contents)], old_contents)
                self.assertEqual(len(new_contents), len(old_contents) + i)
                for ref in old_contents:
                    self.assertEqual(before.xref_stream_raw(ref), after.xref_stream_raw(ref))
                old_resource = int(before.xref_get_key(old_page.xref, "Resources")[1].split()[0])
                new_resource = int(after.xref_get_key(new_page.xref, "Resources")[1].split()[0])
                self.assertEqual(old_resource == new_resource, i == 0)
                self.assertEqual(before.xref_object(old_resource), after.xref_object(old_resource))
                self.assertEqual(before.xref_get_key(old_resource, "XObject"), after.xref_get_key(new_resource, "XObject"))
                image_xref = old_page.get_images()[0][0]
                self.assertEqual(before.xref_stream_raw(image_xref), after.xref_stream_raw(image_xref))
            self.assertIn(b"3 Tr", after.xref_stream(after[1].get_contents()[-1]))
            self.assertEqual(after.xref_stream(self.font_ref), self.embedded)
        self.assertEqual(ASSET.read_bytes(), self.font)
        print(f"Unmodified OFL asset SHA-256 {hashlib.sha256(self.font).hexdigest()}")

    def test_unsupported_unicode_is_rejected_not_substituted(self):
        with self.assertRaisesRegex(ValueError, "lacks exact Unicode glyph"):
            _font_details(self.font, "\u0378")
        if self.compact:
            with self.assertRaisesRegex(ValueError, "lacks exact Unicode glyph"):
                _compact_font(self.font, "\u0378")

    def test_fixture_caller_exclusive_create_does_not_replace_existing(self):
        previous = self.fixture.candidate.read_bytes()
        with self.assertRaises(FileExistsError):
            with self.fixture.candidate.open("xb") as stream:
                stream.write(b"unexpected")
        self.assertEqual(self.fixture.candidate.read_bytes(), previous)

    def test_independent_pdfjs_reader_exact_search_strings_and_display_geometry(self):
        probe = Path(__file__).with_name("pdf_unicode_reader_probe.mjs")
        def read(data):
            result = subprocess.run(["node", str(probe)], input=data, capture_output=True, timeout=120, check=True)
            if self.compact:
                self.assertEqual(result.stderr, b"", "compact PDF.js reader emitted diagnostics")
            elif result.stderr:
                print(result.stderr.decode("utf-8", errors="replace").strip())
            return json.loads(result.stdout)
        source, candidate = read(self.fixture.source.read_bytes()), read(self.output)
        self.assertEqual(source["version"], candidate["version"])
        self.assertEqual(source["mode"], "synthetic-reader-only")
        self.assertEqual(candidate["mode"], "synthetic-reader-only")
        self.assertEqual(len(source["pages"]), 2)
        self.assertEqual(len(candidate["pages"]), 2)
        for i, (original, after) in enumerate(zip(source["pages"], candidate["pages"])):
            self.assertEqual(original["items"], [])
            self.assertEqual(original["display"], after["display"])
            self.assertEqual(original["rotation"], after["rotation"])
            if i == 0:
                self.assertEqual(after["items"], [])
        items = candidate["pages"][1]["items"]
        self.assertEqual(sorted(i["text"] for i in items), sorted(m.text for m in B))
        for marker in B:
            item, = [i for i in items if i["text"] == marker.text]
            for actual, expected in zip(item["baseline"], marker.baseline):
                self.assertAlmostEqual(actual, expected, places=5)
            box = pdf.Rect(item["box"])
            self.assertGreater(box.get_area(), 0)
            self.assertGreaterEqual((box & pdf.Rect(marker.region)).get_area() / box.get_area(), 0.80)
            opposite = next(m for m in B if m != marker)
            self.assertEqual((box & pdf.Rect(opposite.region)).get_area(), 0)
        print(f"PDF.js {candidate['version']}: actual text content / displayed geometry PASS (not native application or visual gate)")


class CompactUnicodeLayerProof(UnicodeLayerProof):
    compact = True

    def test_compact_font_has_exact_required_cids_and_renamed_subset(self):
        text = "".join(marker.text for marker in B)
        source_codes, source_widths, source_metrics = _font_details(self.font, text)
        codes, widths, metrics = _font_details(self.embedded, text, SUBSET_FONT_NAME)
        self.assertEqual((codes, widths, metrics[4:]), (source_codes, source_widths, source_metrics[4:]))
        with TTFont(BytesIO(self.embedded)) as font:
            self.assertEqual(set(font.getBestCmap()), {ord(char) for char in text})
            cff = font["CFF "].cff
            top = cff.topDictIndex[0]
            self.assertEqual(cff.fontNames, [SUBSET_FONT_NAME])
            self.assertEqual(top.FamilyName, "Faro Proof")
            self.assertTrue(all(fd.FontName.startswith("FaroProof-Regular-FD") for fd in top.FDArray))
            for record in font["name"].names:
                if record.nameID in (1, 3, 4, 6, 16):
                    self.assertNotIn("Source", record.toUnicode())
        # Relative size bounds leave room for platform/FontTools variation while
        # detecting a silent return to full embedding or excess PDF overhead.
        self.assertLess(len(self.embedded), len(self.font) // 100)
        self.assertLess(len(self.output), self.fixture.source.stat().st_size * 2)
        print(f"In-document subset {len(self.embedded)}B from {len(self.font)}B; "
              f"source PDF {self.fixture.source.stat().st_size}B, compact PDF {len(self.output)}B")


if __name__ == "__main__":
    unittest.main()
