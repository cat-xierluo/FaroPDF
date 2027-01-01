"""PyMuPDF import shim: prefer the new `pymupdf` name, fall back to the legacy `fitz` alias."""

try:  # PyMuPDF >= 1.24 exposes `pymupdf`; the `fitz` alias is deprecated and will be removed.
    import pymupdf as fitz  # type: ignore
except ImportError:  # pragma: no cover - older PyMuPDF releases
    import fitz  # type: ignore

__all__ = ["fitz"]
