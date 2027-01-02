#!/usr/bin/env python3
"""Opt-in gateway protocol QA; always uploads a generated fictional image-only PDF."""
import argparse
import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading
from urllib.parse import urlsplit
import zlib

PROVIDERS = {"paddleocr": "/ocr/pdf", "mineru": "/mineru/ocr"}
MARKER = "FAROPDF OCR 12345"
MAX_BYTES = 16 * 1024 * 1024
SAFE_ENV = {key: os.environ[key] for key in ("PATH", "SystemRoot", "WINDIR", "TEMP", "TMP")
            if key in os.environ}


def tool(*args, timeout=15, capture_limit=64 * 1024):
    # Keep parser diagnostics in bounded memory only; discard stderr.
    result = []
    child = subprocess.Popen(args, env=SAFE_ENV, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL)
    def read():
        result.append(child.stdout.read(capture_limit + 1))
        if len(result[0]) > capture_limit and child.poll() is None:
            child.kill()
    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    try:
        child.wait(timeout=timeout)
        reader.join(timeout=1)
        if (reader.is_alive() or not result or len(result[0]) > capture_limit
                or child.returncode):
            raise ValueError("local tool output not usable")
        return result[0]
    finally:
        if child.poll() is None:
            child.kill()
        child.wait()
        reader.join(timeout=1)
        child.stdout.close()


def supported_curl_version(info):
    # Since 8.4.0 --max-filesize also stops unknown-size responses in progress.
    match = re.match(rb"curl (\d+)\.(\d+)\.(\d+).*?libcurl/(\d+)\.(\d+)\.(\d+)", info)
    return bool(match and tuple(map(int, match.groups()[:3])) >= (8, 4, 0)
                and tuple(map(int, match.groups()[3:])) >= (8, 4, 0))


def build_pdf(image=None, hidden=False):
    """Minimal deterministic one-page PDF; image is (width, height, gray pixels)."""
    text = f"BT /F1 34 Tf 28 75 Td {'3 Tr ' if hidden else ''}({MARKER}) Tj ET".encode()
    def stream(data, attrs=b""):
        return b"<< /Length %d %s >>\nstream\n" % (len(data), attrs) + data + b"\nendstream"
    resources = b"/Font << /F1 4 0 R >>"
    contents = text
    if image:
        resources += b" /XObject << /Im1 6 0 R >>"
        contents = b"q 400 0 0 160 0 0 cm /Im1 Do Q\n" + (text if hidden else b"")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 160] /Resources << "
        + resources + b" >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        stream(contents),
    ]
    if image:
        width, height, pixels = image
        attrs = (b"/Type /XObject /Subtype /Image /Width %d /Height %d "
                 b"/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode") % (width, height)
        objects.append(stream(zlib.compress(pixels), attrs))
    data = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for i, obj in enumerate(objects, 1):
        offsets.append(len(data))
        data.extend(b"%d 0 obj\n" % i + obj + b"\nendobj\n")
    xref = len(data)
    data.extend(b"xref\n0 %d\n0000000000 65535 f \n" % len(offsets))
    for pos in offsets[1:]:
        data.extend(b"%010d 00000 n \n" % pos)
    data.extend(b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(offsets), xref))
    return bytes(data)


def sample(directory):
    source = directory / "seed.pdf"
    source.write_bytes(build_pdf())
    prefix = directory / "raster"
    tool("pdftoppm", "-gray", "-r", "150", "-singlefile", str(source), str(prefix))
    raster = prefix.with_suffix(".pgm").read_bytes()
    match = re.match(rb"P5\s+(\d+)\s+(\d+)\s+255\n", raster)
    if not match:
        raise ValueError("unexpected raster format")
    width, height = map(int, match.groups())
    pixels = raster[match.end():]
    if len(pixels) != width * height or min(pixels) == max(pixels):
        raise ValueError("invalid raster")
    image = width, height, pixels
    scan = directory / "synthetic.pdf"
    scan.write_bytes(build_pdf(image))
    if tool("pdftotext", str(scan), "-").strip():
        raise ValueError("sample unexpectedly contains text")
    return scan, build_pdf(image, hidden=True)


def valid_pdf(path):
    if not path.is_file() or not 0 < path.stat().st_size <= MAX_BYTES:
        return False
    with path.open("rb") as handle:
        if handle.read(5) != b"%PDF-":
            return False
    try:
        info = tool("pdfinfo", str(path))
        if not re.search(rb"^Pages:\s+1\s*$", info, re.M):
            return False
        text = tool("pdftotext", "-f", "1", "-l", "1", str(path), "-").decode("utf-8")
        images = tool("pdfimages", "-f", "1", "-l", "1", "-list", str(path))
    except (OSError, ValueError, subprocess.SubprocessError, UnicodeError):
        return False
    return (MARKER in " ".join(text.split())
            and bool(re.search(rb"^\s*1\s+\d+\s+image\s+", images, re.M)))


def quoted(value):
    if any(c in value for c in ("\r", "\n", "\x00")):
        raise ValueError("unsupported configuration")
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def curl_config(url, key, source, output):
    # Endpoint, key and multipart fields never appear in argv or in a config file.
    def form_quote(value):
        return value.replace("\\", "\\\\").replace('"', '\\"')
    form = 'file=@"' + form_quote(str(source)) + '";filename="synthetic.pdf"'
    return ("url = " + quoted(url) + "\nheader = " + quoted("Authorization: Bearer " + key)
            + "\nform = " + quoted(form) + "\noutput = " + quoted(str(output)) + "\n").encode()


def call(url, key, source, output, *, fixture=False, seconds=600, cancel_when=None):
    command = ["curl", "-q", "--globoff", "--silent", "--fail", "--max-time", str(seconds),
               "--max-filesize", str(MAX_BYTES), "--proto", "=http" if fixture else "=https",
               "--noproxy", "*", "-X", "POST", "-K", "-", "--write-out", "%{http_code}"]
    child = subprocess.Popen(command, env=SAFE_ENV, stdin=subprocess.PIPE,
                             stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        child.stdin.write(curl_config(url, key, source, output))
        child.stdin.close()
        if cancel_when is not None:
            # A fixture signals only after receiving the whole request and sending
            # partial response bytes. Do not report cancellation of an unstarted call.
            if not cancel_when.wait(5) or child.poll() is not None:
                return "CANCEL_NOT_OBSERVED", 0
            child.terminate()
            child.wait(timeout=5)
            return "CANCELLED", 0
        child.wait(timeout=seconds + 5)
        status = child.stdout.read(4).decode("ascii")
        status = int(status) if re.fullmatch(r"\d{3}", status) else 0
        if child.returncode == 63:
            return "LIMIT_EXCEEDED", status
        if child.returncode == 28:
            return "TIMEOUT", status
        if child.returncode == 22 and status in (401, 403):
            return "AUTH_REJECTED", status
        if child.returncode != 0 or not 200 <= status < 300:
            return "REQUEST_FAILED", status
        return ("PDF_OK" if valid_pdf(output) else "INVALID_PDF"), status
    finally:
        if child.poll() is None:
            child.kill()
        child.wait()
        if not child.stdin.closed:
            child.stdin.close()
        child.stdout.close()


def run_case(url, key, source, **kwargs):
    # Never publish a response. Remove private partial files and successful PDF alike.
    with tempfile.TemporaryDirectory(prefix="faropdf-gateway-response-") as work:
        stage = Path(work)
        output = stage / "response.pdf"
        result, status = call(url, key, source, output, **kwargs)
        within_limit = not output.exists() or output.stat().st_size <= MAX_BYTES
    return {"result": result, "http_status": status or None,
            "response_within_limit": within_limit, "response_removed": not stage.exists()}


def fixtures(source, response):
    cases = {"success": "PDF_OK", "invalid_key": "AUTH_REJECTED",
             "timeout": "TIMEOUT", "cancel": "CANCELLED", "response_limit": "LIMIT_EXCEEDED"}
    rows = []
    for provider, path in PROVIDERS.items():
        for scenario, expected in cases.items():
            partial = threading.Event()
            finished = threading.Event()
            seen = []
            class Handler(BaseHTTPRequestHandler):
                def log_message(self, *_):
                    pass
                def do_POST(self):
                    size = int(self.headers.get("Content-Length", "0"))
                    body = self.rfile.read(size)
                    auth = self.headers.get("Authorization")
                    # Match the existing Rust fixture contract, not any vendor-native API.
                    seen.append(self.path == path and b'name="file"; filename="synthetic.pdf"' in body
                                and source.read_bytes() in body and
                                auth == ("Bearer fictional-invalid" if scenario == "invalid_key"
                                         else "Bearer fictional-fixture"))
                    if not seen[-1]:
                        self.send_error(400)
                        return
                    self.send_response(401 if scenario == "invalid_key" else 200)
                    body_out = b'{"error":"invalid fictional credential"}' if scenario == "invalid_key" else response
                    if scenario != "response_limit":
                        self.send_header("Content-Length", str(len(body_out)))
                    self.end_headers()
                    try:
                        if scenario == "response_limit":
                            # A normal size-limit fixture with no Content-Length.
                            chunk = b"R" * 65536
                            for _ in range(MAX_BYTES // len(chunk) + 1):
                                self.wfile.write(chunk)
                            self.wfile.flush()
                        elif scenario in ("timeout", "cancel"):
                            self.wfile.write(response[:64])
                            self.wfile.flush()
                            partial.set()
                            finished.wait(10)
                        else:
                            self.wfile.write(body_out)
                    except (BrokenPipeError, ConnectionResetError):
                        pass
            with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    row = run_case(f"http://127.0.0.1:{server.server_port}{path}",
                                   "fictional-invalid" if scenario == "invalid_key" else "fictional-fixture",
                                   source, fixture=True, seconds=1 if scenario == "timeout" else 10,
                                   cancel_when=partial if scenario == "cancel" else None)
                finally:
                    finished.set()
                    server.shutdown()
                    thread.join()
            rows.append({"provider": provider, "scenario": scenario, **row,
                         "pass": row["result"] == expected and row["response_removed"] and row["response_within_limit"] and
                         seen == [True] and (scenario not in ("timeout", "cancel") or partial.is_set())})
    return rows


def gateway_url(provider, endpoint, key):
    endpoint = endpoint.rstrip("/")
    parsed = urlsplit(endpoint)
    # No embedded credentials, query, fragment, redirect or non-HTTPS destination.
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username is not None
            or parsed.password is not None or "?" in endpoint or "#" in endpoint
            or not key.strip() or any(c.isspace() for c in endpoint)
            or any(c in key for c in "\r\n\x00")):
        raise ValueError("missing or invalid local configuration")
    return endpoint + PROVIDERS[provider]


def real_success(provider, source):
    prefix = "FAROPDF_" + provider.upper()
    endpoint = os.environ.get(prefix + "_ENDPOINT", "")
    key = os.environ.get(prefix + "_KEY", "")
    row = run_case(gateway_url(provider, endpoint, key), key, source)
    return [{"provider": provider, "scenario": "success", **row,
             "pass": row["result"] == "PDF_OK" and row["response_removed"] and row["response_within_limit"]}]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--fixtures", action="store_true", help="loopback only; no provider variables read")
    mode.add_argument("--real-success", choices=PROVIDERS, help="one request to the authorized gateway")
    parser.add_argument("--confirm-synthetic-upload", action="store_true")
    args = parser.parse_args()
    if args.real_success and not args.confirm_synthetic_upload:
        parser.error("real success requires explicit --confirm-synthetic-upload")
    kind = "LOOPBACK_FIXTURE" if args.fixtures else "OWNER_AUTHORIZED_SUCCESS"
    try:
        if not supported_curl_version(tool("curl", "-q", "--version")):
            print(json.dumps({"mode": kind, "result": "CURL_8_4_REQUIRED"}))
            return 1
        with tempfile.TemporaryDirectory(prefix="faropdf-gateway-sample-") as work:
            source, response = sample(Path(work))
            # Validate the verifier itself: unsearchable input and valid dual-layer fixture.
            verified = Path(work) / "fixture.pdf"
            verified.write_bytes(response)
            if valid_pdf(source) or not valid_pdf(verified):
                raise ValueError("sample self-check failed")
            rows = fixtures(source, response) if args.fixtures else real_success(args.real_success, source)
        result = {"mode": kind, "date_utc": datetime.datetime.now(datetime.timezone.utc).date().isoformat(),
                  "rows": rows, "synthetic_sample_removed": not Path(work).exists()}
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if all(r["pass"] for r in rows) and result["synthetic_sample_removed"] else 1
    except KeyboardInterrupt:
        print(json.dumps({"mode": kind, "result": "INTERRUPTED"}))
        return 130
    except (OSError, ValueError, subprocess.SubprocessError):
        # Never echo endpoint, key, response body, tool stderr, paths or exception strings.
        print(json.dumps({"mode": kind, "result": "LOCAL_QA_FAILED"}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
