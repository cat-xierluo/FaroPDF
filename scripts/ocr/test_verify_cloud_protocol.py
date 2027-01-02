"""Pure local controls for the opt-in protocol QA; no provider network."""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import verify_cloud_protocol as qa


class Controls(unittest.TestCase):
    def test_curl_version_gate(self):
        self.assertTrue(qa.supported_curl_version(b"curl 8.4.0 (test) libcurl/8.4.0"))
        self.assertTrue(qa.supported_curl_version(b"curl 8.14.1 (test) libcurl/8.14.1"))
        for value in (b"curl 8.3.9 (test) libcurl/8.3.9",
                      b"curl 8.4.0 (test) libcurl/8.3.9",
                      b"curl unknown"):
            self.assertFalse(qa.supported_curl_version(value))

    def test_gateways_have_one_unambiguous_path(self):
        endpoint = "https://example.invalid/compatible/"
        self.assertEqual(qa.gateway_url("paddleocr", endpoint, "fictional"),
                         "https://example.invalid/compatible/ocr/pdf")
        self.assertEqual(qa.gateway_url("mineru", endpoint, "fictional"),
                         "https://example.invalid/compatible/mineru/ocr")
        for suffix in ("?", "#", "?mode=example", "#example"):
            with self.subTest(suffix=suffix), self.assertRaises(ValueError):
                qa.gateway_url("mineru", endpoint + suffix, "fictional")

    def test_page_count_checked_before_text_or_image_parsers(self):
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "synthetic.pdf"
            path.write_bytes(b"%PDF-1.4")
            with patch.object(qa, "tool", return_value=b"Pages: 2\n") as run:
                self.assertFalse(qa.valid_pdf(path))
                run.assert_called_once_with("pdfinfo", str(path))
            with patch.object(qa, "tool", side_effect=[b"Pages: 1\n", qa.MARKER.encode(),
                                                       b" 1 0 image 100 100\n"]) as run:
                self.assertTrue(qa.valid_pdf(path))
                self.assertEqual(run.call_args_list[1].args,
                                 ("pdftotext", "-f", "1", "-l", "1", str(path), "-"))
                self.assertEqual(run.call_args_list[2].args,
                                 ("pdfimages", "-f", "1", "-l", "1", "-list", str(path)))

    def test_local_parser_output_and_time_bounded(self):
        self.assertEqual(qa.tool(sys.executable, "-c", "print('ok')", capture_limit=8), b"ok\n")
        with self.assertRaises(ValueError):
            qa.tool(sys.executable, "-c", "print('fictional text' * 100)", capture_limit=64)
        with self.assertRaises(qa.subprocess.TimeoutExpired):
            qa.tool(sys.executable, "-c", "import time; time.sleep(2)", timeout=0.2)


if __name__ == "__main__":
    unittest.main()
