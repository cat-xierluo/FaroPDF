"""Test-only #146 feasibility proof: existing unmodified OFL Source Han Sans asset.

Not production OCR or a generic PDF writer. This deliberately embeds ONE full
CID-keyed OpenType font in a generated two-page fixture. It is much larger than a
production subset. FontTools/PyMuPDF are existing local test tools only. Future Rust
/lopdf code must own resource inheritance, graphics-state isolation, font parsing,
validation and staged/no-clobber/cancellation; none is inferred from this test.
"""
from io import BytesIO
from pathlib import Path

import pymupdf as pdf
from fontTools.ttLib import TTFont

from pdf_fixture import B, FONT_SIZE, Fixture

ASSET = Path(__file__).resolve().parents[3] / "assets/fonts/SourceHanSansSC-Regular.otf"
FONT_NAME = "SourceHanSansSC-Regular"


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _new_object(document, value):
    xref = document.get_new_xref()
    document.update_object(xref, value)
    return xref


def _new_stream(document, data, dictionary="<<>>"):
    xref = _new_object(document, dictionary)
    document.update_stream(xref, data)
    return xref


def _font_details(font_bytes, text):
    # Source font is CID keyed, NOT a TrueType GID-based CIDFontType2. Never
    # confuse Unicode, an index in glyph order and the source CFF CID.
    with TTFont(BytesIO(font_bytes)) as font:
        top = font["CFF "].cff.topDictIndex[0]
        _require(top.ROS == ("Adobe", "Identity", 0), "unexpected original font ROS")
        _require(font["name"].getDebugName(6) == FONT_NAME, "unexpected original font name")
        _require(font["head"].unitsPerEm == 1000, "unexpected units per em")
        cmap = font.getBestCmap()
        codes = {}
        widths = {}
        for char in sorted(set(text), key=ord):
            # Independent source codes allow different Unicode characters to share a CID.
            # Reject unsupported/control/surrogate characters instead of writing .notdef.
            _require(ord(char) >= 32 and not 0xD800 <= ord(char) <= 0xDFFF, "unsupported character")
            glyph = cmap.get(ord(char), "")
            _require(glyph.startswith("cid") and glyph[3:].isdigit(), "font lacks exact Unicode glyph")
            cid = int(glyph[3:])
            _require(0 < cid < 65536, "unusable CID")
            width = font["hmtx"].metrics[glyph][0]
            _require(width > 0 and width <= 3000, "unsupported glyph width")
            codes[char] = (len(codes) + 1, cid)
            widths[cid] = width
        _require(len(codes) < 65536, "too many proof codes")
        head = font["head"]
        metrics = (head.xMin, head.yMin, head.xMax, head.yMax,
                   font["hhea"].ascent, font["hhea"].descent, font["OS/2"].sCapHeight)
    return codes, widths, metrics


def _cmap_header(name, cmap_type):
    return ("/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n"
            "/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> def\n"
            f"/CMapName /{name} def\n/CMapType {cmap_type} def\n/WMode 0 def\n"
            "1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n")


def _cmap_footer():
    return "endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n"


def _mapping_stream(codes, unicode):
    kind = "bfchar" if unicode else "cidchar"
    header = _cmap_header("FaroProofUnicode" if unicode else "FaroProofEncoding", 2 if unicode else 1)
    pairs = []
    for char, (code, cid) in codes.items():
        target = "<" + char.encode("utf-16-be").hex().upper() + ">" if unicode else str(cid)
        pairs.append(f"<{code:04X}> {target}\n")
    # PDF CMap blocks are bounded to at most 100 mappings each.
    blocks = "".join(f"{len(pairs[i:i+100])} begin{kind}\n" + "".join(pairs[i:i+100]) + f"end{kind}\n"
                     for i in range(0, len(pairs), 100))
    return (header + blocks + _cmap_footer()).encode("ascii")


def _embed_font(document, font_bytes, codes, widths, metrics):
    xmin, ymin, xmax, ymax, ascent, descent, cap = metrics
    file_ref = _new_stream(document, font_bytes, "<< /Subtype /OpenType >>")
    descriptor = _new_object(document, f"<< /Type /FontDescriptor /FontName /{FONT_NAME} /Flags 4 "
                            f"/FontBBox [{xmin} {ymin} {xmax} {ymax}] /ItalicAngle 0 /Ascent {ascent} "
                            f"/Descent {descent} /CapHeight {cap} /StemV 80 /FontFile3 {file_ref} 0 R >>")
    width_array = " ".join(f"{cid} [{width}]" for cid, width in sorted(widths.items()))
    descendant = _new_object(document, f"<< /Type /Font /Subtype /CIDFontType0 /BaseFont /{FONT_NAME} "
                            "/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> "
                            f"/FontDescriptor {descriptor} 0 R /DW 1000 /W [{width_array}] >>")
    encoding = _new_stream(document, _mapping_stream(codes, False),
                           "<< /Type /CMap /CMapName /FaroProofEncoding /WMode 0 "
                           "/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> >>")
    unicode_map = _new_stream(document, _mapping_stream(codes, True))
    root = _new_object(document, f"<< /Type /Font /Subtype /Type0 /BaseFont /{FONT_NAME} "
                       f"/Encoding {encoding} 0 R /DescendantFonts [{descendant} 0 R] /ToUnicode {unicode_map} 0 R >>")
    return root, file_ref


def append_known_b_only_layer(fixture: Fixture, font_bytes: bytes) -> tuple[bytes, int]:
    """Only the fixture's scan B geometry is supported. Returns in-memory bytes.

    Caller may publish to its synthetic output path with exclusive creation. No
    user-facing file access, provider or runtime dependency is introduced.
    """
    codes, widths, metrics = _font_details(font_bytes, "".join(marker.text for marker in B))
    with pdf.open(fixture.source) as document:
        _require(len(document) == 2, "unexpected fixture page count")
        page = document[1]
        _require(page.rotation == 90 and tuple(page.cropbox) == (47, 63, 347, 563), "unexpected fixture geometry")
        _require(document.xref_get_key(page.xref, "CropBox") == ("array", "[47 67 347 567]"), "unexpected raw PDF crop")
        resource_kind, resource_value = document.xref_get_key(page.xref, "Resources")
        _require(resource_kind == "xref", "proof needs direct page resource reference")
        old_resource = int(resource_value.split()[0])
        _require(document.xref_get_key(old_resource, "Font")[0] == "null", "proof does not handle existing font resources")
        # Clone the selected page's resource dictionary, never mutate the original or A.
        new_resource = _new_object(document, document.xref_object(old_resource))
        font_ref, file_ref = _embed_font(document, font_bytes, codes, widths, metrics)
        document.xref_set_key(new_resource, "Font", f"<< /FaroVisionProof {font_ref} 0 R >>")
        document.xref_set_key(page.xref, "Resources", f"{new_resource} 0 R")
        commands = [f"q\nBT\n/FaroVisionProof {FONT_SIZE:g} Tf\n3 Tr\n"]
        for marker in B:
            x, y = marker.baseline
            # Independently authored fixture contract only: /Rotate 90, raw CropBox
            # [47 67 347 567], upright top-left baseline (x,y) -> PDF (47+y,67+x).
            tx, ty = 47 + y, 67 + x
            encoded = "".join(f"{codes[char][0]:04X}" for char in marker.text)
            commands.append(f"0 1 -1 0 {tx:g} {ty:g} Tm\n<{encoded}> Tj\n")
        commands.append("ET\nQ\n")
        added = _new_stream(document, "".join(commands).encode("ascii"))
        old_contents = page.get_contents()
        _require(len(old_contents) == 1, "proof needs one known balanced fixture stream")
        refs = " ".join(f"{xref} 0 R" for xref in [*old_contents, added])
        document.xref_set_key(page.xref, "Contents", f"[{refs}]")
        # Keep the existing object numbers for independent original stream/resource checks.
        return document.tobytes(garbage=0, deflate=False), file_ref
