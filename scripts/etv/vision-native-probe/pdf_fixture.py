"""Synthetic scan-only acceptance oracle for #146; never invokes Vision or the app.

PyMuPDF is a test dependency already used in the OCR tests. No production provider,
external file input, model, network or Python runtime requirement is added by this fixture.
"""
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path

import pymupdf as pdf

DPI = 144
MATRIX = pdf.Matrix(DPI / 72, DPI / 72)
FONT_SIZE = 22


@dataclass(frozen=True)
class Marker:
    text: str
    font: str
    baseline: tuple[float, float]
    region: tuple[float, float, float, float]


# Authored in displayed upright top-left coordinates, independent of the OCR affine.
A = (Marker("合成证据甲", "china-s", (30, 55), (15, 15, 155, 80)),
     Marker("ALPHA 9136", "helv", (275, 255), (260, 215, 430, 280)))
B = (Marker("合成证据乙", "china-s", (30, 55), (15, 15, 155, 80)),
     Marker("BRAVO 4827", "helv", (330, 255), (310, 215, 490, 280)))
ALL_MARKERS = A + B


@dataclass(frozen=True)
class PageSignature:
    media: tuple[float, float, float, float]
    crop: tuple[float, float, float, float]
    display: tuple[float, float, float, float]
    rotation: int
    pixels: tuple[int, int, str]


@dataclass(frozen=True)
class Fixture:
    source: Path
    candidate: Path
    source_sha256: str
    pages: tuple[PageSignature, ...]


def digest(data: bytes) -> str:
    return sha256(data).hexdigest()


def pixel_signature(image: pdf.Pixmap) -> tuple[int, int, str]:
    return image.width, image.height, digest(image.samples)


def page_signature(page: pdf.Page) -> PageSignature:
    return PageSignature(tuple(page.mediabox), tuple(page.cropbox), tuple(page.rect),
                         page.rotation, pixel_signature(page.get_pixmap(matrix=MATRIX, alpha=False)))


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def _authored_pixels(width: int, height: int, markers: tuple[Marker, ...]) -> pdf.Pixmap:
    # First author two real text lines solely to draw a raster; no authoring PDF is saved.
    with pdf.open() as author:
        page = author.new_page(width=width, height=height)
        for marker in markers:
            page.insert_text(marker.baseline, marker.text, fontname=marker.font, fontsize=FONT_SIZE)
            hits = page.search_for(marker.text)
            _require(len(hits) == 1 and pdf.Rect(marker.region).contains(hits[0]), "author marker outside declared region")
        _require(sorted(page.get_text().splitlines()) == sorted(item.text for item in markers), "authored glyph extraction mismatch")
        image = page.get_pixmap(matrix=MATRIX, alpha=False)
        # Verify each declared region actually contains dark pixels, not a blank placeholder.
        for marker in markers:
            x0, y0, x1, y1 = (int(n * DPI / 72) for n in marker.region)
            # RGB image; get one in-memory byte view, no font files or external helpers.
            data = image.samples
            count = 0
            for row in range(y0, y1):
                line = data[(row * image.width + x0) * 3:(row * image.width + x1) * 3:3]
                count += sum(value < 128 for value in line)
            _require(count > 100, "authored marker raster is empty")
        return image


def create_fixture(directory: Path) -> Fixture:
    """Only call with a newly created, empty disposable test directory."""
    directory = directory.resolve(strict=True)
    _require(directory.is_dir() and not any(directory.iterdir()), "fixture directory must be empty")
    source, candidate = directory / "vision-source.pdf", directory / "vision-output.pdf"
    a_image = _authored_pixels(440, 300, A)
    b_image = _authored_pixels(500, 300, B)
    with pdf.open() as document:
        a = document.new_page(width=440, height=300)
        a.insert_image(a.rect, pixmap=a_image)
        b = document.new_page(width=430, height=630)
        b.set_cropbox(pdf.Rect(47, 63, 347, 563))
        # Insert the upright image counterclockwise in unrotated local crop space;
        # /Rotate 90 then displays it upright. Different offsets on all sides.
        b.insert_image(b.rect, pixmap=b_image, rotate=90)
        b.set_rotation(90)
        _require(page_signature(b).pixels == pixel_signature(b_image), "displayed B does not match authored upright pixels")
        _require(page_signature(document[0]).pixels == pixel_signature(a_image), "displayed A does not match authored upright pixels")
        # Write the source bytes with exclusive creation, even in the fresh directory.
        with source.open("xb") as stream:
            stream.write(document.tobytes(garbage=3, deflate=True))
    data = source.read_bytes()
    with pdf.open(stream=data, filetype="pdf") as document:
        _require(len(document) == 2, "source page count")
        pages = tuple(page_signature(page) for page in document)
        for page in document:
            _require(not page.get_text().strip(), "source unexpectedly searchable")
            for marker in ALL_MARKERS:
                _require(not page.search_for(marker.text), "source unexpectedly contains marker text")
        _require(pages[0].pixels == pixel_signature(a_image) and pages[1].pixels == pixel_signature(b_image), "saved fixture raster differs from authored image")
        _require(pages[0].rotation == 0 and pages[0].media == pages[0].crop, "A must be unrotated and uncropped")
        _require(pages[1].rotation == 90 and pages[1].media == (0, 0, 430, 630) and pages[1].crop == (47, 63, 347, 563), "B must preserve asymmetric crop and rotation")
    return Fixture(source, candidate, digest(data), pages)


def _assert_candidate(fixture: Fixture, *, all_pages: bool) -> None:
    """Reader oracle: use only the generated fixture's two fixed files.

    Success means the supplied candidate meets this synthetic test, not that Vision
    generated it. Source hash, both pages' fixed-DPI pixels/boxes/rotation, searchable
    literal strings, and selection geometry must independently agree.
    """
    _require(fixture.source.is_file() and not fixture.source.is_symlink(), "source missing or replaced")
    _require(digest(fixture.source.read_bytes()) == fixture.source_sha256, "original source bytes changed")
    _require(fixture.candidate.is_file() and not fixture.candidate.is_symlink(), "candidate missing")
    _require(not fixture.candidate.samefile(fixture.source), "candidate aliases source")
    with pdf.open(fixture.candidate) as document:
        _require(len(document) == 2, "candidate page count changed")
        for index, page in enumerate(document):
            signature = page_signature(page)
            expected = fixture.pages[index]
            _require((signature.media, signature.crop, signature.display, signature.rotation) ==
                     (expected.media, expected.crop, expected.display, expected.rotation), "page boxes or rotation changed")
            _require(signature.pixels == expected.pixels, "page raster changed at fixed DPI")
        a, b = document[0], document[1]
        if all_pages:
            _assert_target_page(a, A, B, "A")
        else:
            _require(not a.get_text().strip(), "untargeted page A gained text")
            for marker in ALL_MARKERS:
                _require(not a.search_for(marker.text), "untargeted page A gained a marker")
        _assert_target_page(b, B, A, "B")
    _require(digest(fixture.source.read_bytes()) == fixture.source_sha256, "original source bytes changed during verification")

def _assert_target_page(page: pdf.Page, markers: tuple[Marker, ...],
                        other_markers: tuple[Marker, ...], name: str) -> None:
    for marker in other_markers:
        _require(not page.search_for(marker.text), f"other page marker appeared on {name}")
    # Require each exact literal once; overlapping duplicate search results may merge.
    text = page.get_text()
    _require(sorted(text.splitlines()) == sorted(marker.text for marker in markers),
             f"{name} must contain both exact markers once, and no extra text")
    for marker, opposite in [(markers[0], markers[1]), (markers[1], markers[0])]:
        hits = page.search_for(marker.text)
        _require(len(hits) == 1, f"marker must have exactly one search region on {name}")
        # Reader rotation matrix is independent of the production Vision transform.
        region = hits[0] * page.rotation_matrix
        expected_region = pdf.Rect(marker.region)
        other_region = pdf.Rect(opposite.region)
        area = region.get_area()
        _require(area > 0 and (region & expected_region).get_area() / area >= 0.80,
                 f"marker search region does not overlap the authored location on {name}")
        _require((region & other_region).get_area() == 0,
                 f"marker search region overlaps opposite corner on {name}")


def assert_b_only_candidate(fixture: Fixture) -> None:
    """Only B becomes searchable; A must remain a scan-only page."""
    _assert_candidate(fixture, all_pages=False)


def assert_all_pages_candidate(fixture: Fixture) -> None:
    """Both A and B become searchable, with their own independent marker regions."""
    _assert_candidate(fixture, all_pages=True)
