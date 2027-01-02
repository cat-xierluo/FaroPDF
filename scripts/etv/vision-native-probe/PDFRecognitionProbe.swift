// #146 native synthetic PDF-input recognition probe (separate from image-only probe).
// Compile only on an independent Apple SDK runner with Recognition.swift (not main.swift):
// xcrun --sdk macosx swiftc Recognition.swift PDFRecognitionProbe.swift \
//   -framework Vision -framework CoreGraphics -framework CoreText -o vision-pdf-probe
// vision-pdf-probe accepts no arguments; generated scan input stays in memory.
// No PDF text-layer writer, user input, file publishing, or app/provider integration.
// Source candidate only: native compilation and actual Vision PDF result NOT_VERIFIED.
#if os(macOS)
import CoreGraphics
import CoreText
import Darwin
import Foundation

private enum PDFProbeFailure: String, Error {
    case fixture, rasterGeometry, rasterMismatch, unsupportedLanguage, selection, observationMismatch
    case rasterBoxes, rasterDimensions, rasterTransform, rasterCorners
}

private struct Marker {
    let text: String
    let font: String
    let baseline: CGPoint // authored display top-left coordinates
    let region: CGRect
}

private struct ScanSpec {
    let page: Int
    let width: Int
    let height: Int
    let markers: [Marker]
}

private let scanA = ScanSpec(page: 1, width: 440, height: 300, markers: [
    Marker(text: "合成证据甲", font: "PingFangSC-Regular", baseline: CGPoint(x: 30, y: 60),
           region: CGRect(x: 15, y: 15, width: 155, height: 70)),
    Marker(text: "ALPHA 9136", font: "Menlo", baseline: CGPoint(x: 260, y: 250),
           region: CGRect(x: 240, y: 205, width: 190, height: 70)),
])
private let scanB = ScanSpec(page: 2, width: 500, height: 300, markers: [
    Marker(text: "合成证据乙", font: "PingFangSC-Regular", baseline: CGPoint(x: 35, y: 60),
           region: CGRect(x: 15, y: 15, width: 155, height: 70)),
    Marker(text: "BRAVO 4827", font: "Menlo", baseline: CGPoint(x: 330, y: 250),
           region: CGRect(x: 305, y: 205, width: 185, height: 70)),
])
private let renderScale = 2  // 144 DPI; not a product configuration.

private struct Raster {
    let image: CGImage
    let rgb: Data // packed top-to-bottom RGB samples; no caller file or URL.
    var width: Int { image.width }
    var height: Int { image.height }
}

private func rgbBitmap(width: Int, height: Int) throws -> CGContext {
    guard width > 0, height > 0, width <= 1600, height <= 1600,
          let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                  bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.noneSkipLast.rawValue)
    else { throw PDFProbeFailure.fixture }
    context.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: CGFloat(width), height: CGFloat(height)))
    return context
}

private func snapshot(_ context: CGContext) throws -> Raster {
    guard let image = context.makeImage(), let data = context.data,
          image.width == context.width, image.height == context.height,
          context.bytesPerRow >= context.width * 4 else { throw PDFProbeFailure.fixture }
    let pixels = data.assumingMemoryBound(to: UInt8.self)
    var rgb = Data(capacity: image.width * image.height * 3)
    for y in 0..<image.height {
        let row = pixels.advanced(by: y * context.bytesPerRow)
        for x in 0..<image.width {
            rgb.append(contentsOf: [row[x * 4], row[x * 4 + 1], row[x * 4 + 2]])
        }
    }
    return Raster(image: image, rgb: rgb)
}

private func authoredRaster(_ spec: ScanSpec) throws -> Raster {
    let context = try rgbBitmap(width: spec.width * renderScale, height: spec.height * renderScale)
    let scale = CGFloat(renderScale)
    context.scaleBy(x: scale, y: scale)
    context.textMatrix = .identity
    for marker in spec.markers {
        let font = CTFontCreateWithName(marker.font as CFString, 22, nil)
        let attributes: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): font,
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray: 0, alpha: 1),
        ]
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: marker.text, attributes: attributes) as CFAttributedString)
        var ascent: CGFloat = 0, descent: CGFloat = 0
        let width = CTLineGetTypographicBounds(line, &ascent, &descent, nil)
        let bounds = CGRect(x: marker.baseline.x, y: marker.baseline.y - ascent,
                            width: CGFloat(width), height: ascent + descent)
        // Independent authored region check before the raster becomes a PDF image.
        guard width > 0, marker.region.contains(bounds) else { throw PDFProbeFailure.fixture }
        context.textPosition = CGPoint(x: marker.baseline.x, y: CGFloat(spec.height) - marker.baseline.y)
        CTLineDraw(line, context)
    }
    return try snapshot(context)
}

// Eight fixed synthetic input objects. The literal image placements and boxes are
// authored independently of CGPDFPage.getDrawingTransform. No general PDF writer,
// text resources, or output document is exposed by this test.
private func syntheticPDF(a: Raster, b: Raster) -> Data {
    func ascii(_ value: String) -> Data { Data(value.utf8) }
    func stream(_ data: Data, _ dictionary: String = "") -> Data {
        var value = ascii("<< /Length \(data.count) \(dictionary) >>\nstream\n")
        value.append(data)
        value.append(ascii("\nendstream"))
        return value
    }
    func image(_ raster: Raster) -> Data {
        stream(raster.rgb, "/Type /XObject /Subtype /Image /Width \(raster.width) /Height \(raster.height) /ColorSpace /DeviceRGB /BitsPerComponent 8 /Interpolate false")
    }
    let objects = [
        ascii("<< /Type /Catalog /Pages 2 0 R >>"),
        ascii("<< /Type /Pages /Count 2 /Kids [3 0 R 6 0 R] >>"),
        ascii("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 440 300] /Resources << /XObject << /ImA 4 0 R >> >> /Contents 5 0 R >>"),
        image(a),
        stream(ascii("q\n440 0 0 300 0 0 cm\n/ImA Do\nQ\n")),
        ascii("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 430 630] /CropBox [47 67 347 567] /Rotate 90 /Resources << /XObject << /ImB 7 0 R >> >> /Contents 8 0 R >>"),
        image(b),
        // For displayed top-left (x,y), raw PDF point is (47+y, 67+x).
        // Image-space bottom-left normalization therefore maps via [0 500 -300 0 347 67].
        stream(ascii("q\n0 500 -300 0 347 67 cm\n/ImB Do\nQ\n")),
    ]
    var result = ascii("%PDF-1.4\n")
    result.append(contentsOf: [0x25, 0xE2, 0xE3, 0xCF, 0xD3, 0x0A])
    var offsets: [Int] = [0]
    for (index, object) in objects.enumerated() {
        offsets.append(result.count)
        result.append(ascii("\(index + 1) 0 obj\n"))
        result.append(object)
        result.append(ascii("\nendobj\n"))
    }
    let xref = result.count
    result.append(ascii("xref\n0 \(offsets.count)\n0000000000 65535 f \n"))
    for offset in offsets.dropFirst() {
        result.append(ascii(String(format: "%010lld 00000 n \n", Int64(offset))))
    }
    result.append(ascii("trailer\n<< /Size \(offsets.count) /Root 1 0 R >>\nstartxref\n\(xref)\n%%EOF\n"))
    return result
}

private struct RenderReport: Encodable {
    let page: Int
    let rotation: Int
    let mediaBox: [Double]
    let effectiveCropBox: [Double]
    let pixels: [Int]
    let pdfToPixel: [Double]
    let markerInkOverlap: [Double]
}

// Only fixed synthetic fixture geometry. Optional values remain absent until a
// stage is reached; non-finite numeric components become JSON null rather than
// preventing the HOLD report from being encoded.
private struct RasterDiagnostic: Encodable {
    let page: Int
    var stage = "started"
    var rotation: Int? = nil
    var expectedRotation: Int? = nil
    var mediaBox: [Double?]? = nil
    var rawCropBox: [Double?]? = nil // CGPDFPage API crop, before intersection
    var effectiveCropBox: [Double?]? = nil
    var expectedMediaBox: [Double?]? = nil
    var expectedCropBox: [Double?]? = nil
    var displaySize: [Double?]? = nil
    var expectedDisplaySize: [Int]? = nil
    var pixelTarget: [Int]? = nil
    var targetRect: [Double?]? = nil // actual bitmap pixel rectangle
    var logicalDrawingTarget: [Double?]? = nil
    var bitmapScale: [Double?]? = nil
    var initialCTM: [Double?]? = nil
    var scaledCTM: [Double?]? = nil
    var drawingTransform: [Double?]? = nil
    var fullCTM: [Double?]? = nil
    var determinant: Double? = nil
    var rawCorners: [[Double?]]? = nil
    var drawingCorners: [[Double?]]? = nil // logical drawing transform, before bitmap scale
    var actualCorners: [[Double?]]? = nil
    var expectedCorners: [[Double?]]? = nil
    var cornerMatches: [Bool]? = nil
}

private struct PDFObservation: Encodable {
    let text: String
    let confidence: Float
    let normalizedLowerLeft: [Double]
    let pixelLowerLeft: [Double]
    let displayTopLeft: [Double]
    // Pixel BL, BR, TR, TL transformed with the actual full raster CTM inverse.
    let pdfQuad: [[Double]]
}

private struct RecognitionPage: Encodable {
    let page: Int
    let observations: [PDFObservation]
}

// Diagnostic payload is confined to the fixed generated page B; there is no
// caller document or file path. Keep failed observations distinct from accepted
// RecognitionPage output, even when one observation invalidates the whole page.
private struct ObservationDiagnostic: Encodable {
    let text: String
    let confidence: Float
    let normalizedLowerLeft: [Double]
    let pixelLowerLeft: [Double]
    let displayTopLeft: [Double]
    let displayArea: Double
    let markerOverlapAreas: [Double]
    let markerOverlapRatios: [Double?]
    let matchingMarkerIndices: [Int]
}

private struct MarkerDiagnostic: Encodable {
    let index: Int
    let expectedText: String
    let region: [Double]
    let actualTokens: [String]
    let actualCompact: String
    let expectedCompact: String
    let exactMatch: Bool
}

private struct RecognitionDiagnostic: Encodable {
    let page = 2
    var stage = "not-attempted"
    var requestedLanguages: [String] = []
    var outputRevision: Int? = nil
    var outputSupportedLanguages: [String]? = nil
    var expectedMarkerRegions: [[Double]] = []
    var observations: [ObservationDiagnostic] = []
    var markers: [MarkerDiagnostic] = []
    var failedObservationIndex: Int? = nil
    var failedMarkerIndex: Int? = nil
}

private struct PDFReport: Encodable {
    let mode = "native-vision-pdf-input-probe-only"
    let pdfTextLayer = "NOT_VERIFIED"
    let pdfOutputWriter = "NOT_VERIFIED"
    let appIntegration = "NOT_VERIFIED"
    let operatingSystem: String
    let status: String
    let revision: Int?
    let supportedLanguages: [String]
    let selectedPages: [Int]
    let renderedPages: [RenderReport]
    let rasterDiagnostics: [RasterDiagnostic]
    let recognitionAttemptedPages: [Int]
    let recognitionDiagnostic: RecognitionDiagnostic
    let recognitionPages: [RecognitionPage]
    let reason: String?
}

private func numbers(_ rect: CGRect) -> [Double] {
    [Double(rect.minX), Double(rect.minY), Double(rect.width), Double(rect.height)]
}
private func point(_ p: CGPoint) -> [Double] { [Double(p.x), Double(p.y)] }
private func finite(_ value: CGFloat) -> Double? { value.isFinite ? Double(value) : nil }
private func diagnosticRect(_ rect: CGRect) -> [Double?] {
    [rect.minX, rect.minY, rect.width, rect.height].map(finite)
}
private func diagnosticAffine(_ transform: CGAffineTransform) -> [Double?] {
    [transform.a, transform.b, transform.c, transform.d, transform.tx, transform.ty].map(finite)
}
private func diagnosticPoint(_ p: CGPoint) -> [Double?] { [finite(p.x), finite(p.y)] }
private func area(_ rect: CGRect) -> CGFloat { rect.isNull || rect.isEmpty ? 0 : rect.width * rect.height }

private func near(_ actual: CGPoint, _ expected: CGPoint) -> Bool {
    abs(actual.x - expected.x) < 0.01 && abs(actual.y - expected.y) < 0.01
}

private func checkCorners(_ transform: CGAffineTransform, drawing: CGAffineTransform, crop: CGRect, spec: ScanSpec, width: Int, height: Int, diagnostic: inout RasterDiagnostic) throws {
    let raw = [CGPoint(x: crop.minX, y: crop.minY), CGPoint(x: crop.maxX, y: crop.minY),
               CGPoint(x: crop.maxX, y: crop.maxY), CGPoint(x: crop.minX, y: crop.maxY)]
    let w = CGFloat(width), h = CGFloat(height)
    // Raw crop corners BL, BR, TR, TL have explicitly authored destinations for
    // the two distinct scans. Do not derive these through the transform under test.
    let expected = spec.page == 1
        ? [CGPoint(x: 0, y: 0), CGPoint(x: w, y: 0), CGPoint(x: w, y: h), CGPoint(x: 0, y: h)]
        : [CGPoint(x: 0, y: h), CGPoint(x: 0, y: 0), CGPoint(x: w, y: 0), CGPoint(x: w, y: h)]
    let actual = raw.map { $0.applying(transform) }
    let matches = zip(actual, expected).map { near($0.0, $0.1) }
    diagnostic.rawCorners = raw.map(diagnosticPoint)
    diagnostic.drawingCorners = raw.map { diagnosticPoint($0.applying(drawing)) }
    diagnostic.actualCorners = actual.map(diagnosticPoint)
    diagnostic.expectedCorners = expected.map(diagnosticPoint)
    diagnostic.cornerMatches = matches
    // Same four exact checks and tolerance; diagnostics never turn HOLD into PASS.
    guard matches.allSatisfy({ $0 }) else { throw PDFProbeFailure.rasterCorners }
}

// An independent dark-ink overlap oracle compares the actual PDF raster to the
// upright authored raster. It checks each declared marker region, plus rejects
// displaced ink outside them; this catches flips/mirrors/double rotation even
// when the output image dimensions look correct. Colour/interpolation variation
// is tolerated; no claim of identical rendering across devices.
private func checkRaster(_ actual: Raster, _ authored: Raster, spec: ScanSpec) throws -> [Double] {
    guard actual.width == authored.width, actual.height == authored.height else { throw PDFProbeFailure.rasterMismatch }
    let before = [UInt8](authored.rgb), after = [UInt8](actual.rgb)
    guard before.count == actual.width * actual.height * 3, after.count == before.count else { throw PDFProbeFailure.rasterMismatch }
    var expectedCount = [Int](repeating: 0, count: spec.markers.count)
    var actualCount = expectedCount, overlap = expectedCount
    let scaleX = CGFloat(actual.width) / CGFloat(spec.width)
    let scaleY = CGFloat(actual.height) / CGFloat(spec.height)
    for y in 0..<actual.height {
        for x in 0..<actual.width {
            let index = (y * actual.width + x) * 3
            let a = before[index] < 128 && before[index + 1] < 128 && before[index + 2] < 128
            let b = after[index] < 128 && after[index + 1] < 128 && after[index + 2] < 128
            if !a && !b { continue }
            let displayed = CGPoint(x: (CGFloat(x) + 0.5) / scaleX, y: (CGFloat(y) + 0.5) / scaleY)
            let regions = spec.markers.indices.filter { spec.markers[$0].region.contains(displayed) }
            guard regions.count == 1, let region = regions.first else { throw PDFProbeFailure.rasterMismatch }
            if a { expectedCount[region] += 1 }
            if b { actualCount[region] += 1 }
            if a && b { overlap[region] += 1 }
        }
    }
    return try spec.markers.indices.map { index in
        let union = expectedCount[index] + actualCount[index] - overlap[index]
        guard expectedCount[index] > 100, actualCount[index] > 100, union > 0 else { throw PDFProbeFailure.rasterMismatch }
        let score = Double(overlap[index]) / Double(union)
        guard score >= 0.80 else { throw PDFProbeFailure.rasterMismatch }
        return score
    }
}

private func rasterize(_ page: CGPDFPage, spec: ScanSpec, authored: Raster, diagnostic: inout RasterDiagnostic) throws -> (Raster, CGAffineTransform, RenderReport) {
    diagnostic.stage = "boxes"
    let media = page.getBoxRect(.mediaBox)
    let rawCrop = page.getBoxRect(.cropBox)
    let crop = rawCrop.intersection(media)
    let rotation = Int(page.rotationAngle)
    let expectedMedia = spec.page == 1 ? CGRect(x: 0, y: 0, width: 440, height: 300) : CGRect(x: 0, y: 0, width: 430, height: 630)
    let expectedCrop = spec.page == 1 ? expectedMedia : CGRect(x: 47, y: 67, width: 300, height: 500)
    diagnostic.rotation = rotation
    diagnostic.expectedRotation = spec.page == 1 ? 0 : 90
    diagnostic.mediaBox = diagnosticRect(media)
    diagnostic.rawCropBox = diagnosticRect(rawCrop)
    diagnostic.effectiveCropBox = diagnosticRect(crop)
    diagnostic.expectedMediaBox = diagnosticRect(expectedMedia)
    diagnostic.expectedCropBox = diagnosticRect(expectedCrop)
    guard media == expectedMedia, crop == expectedCrop, rotation == (spec.page == 1 ? 0 : 90) else { throw PDFProbeFailure.rasterBoxes }
    // Effective crop and existing PDF rotation determine the actual raster size.
    let w = rotation == 90 ? crop.height : crop.width
    let h = rotation == 90 ? crop.width : crop.height
    diagnostic.stage = "dimensions"
    diagnostic.displaySize = [finite(w), finite(h)]
    diagnostic.expectedDisplaySize = [spec.width, spec.height]
    guard w == CGFloat(spec.width), h == CGFloat(spec.height) else { throw PDFProbeFailure.rasterDimensions }
    diagnostic.stage = "bitmap"
    let context = try rgbBitmap(width: Int(w) * renderScale, height: Int(h) * renderScale)
    let target = CGRect(x: 0, y: 0, width: CGFloat(context.width), height: CGFloat(context.height))
    diagnostic.pixelTarget = [context.width, context.height]
    diagnostic.targetRect = diagnosticRect(target)
    diagnostic.stage = "transform"
    context.interpolationQuality = .none
    diagnostic.initialCTM = diagnosticAffine(context.ctm)
    // The real macOS 15 Intel and arm64 probe centered A at its original
    // 440 x 300 size when asked for an 880 x 600 target. Do not assume the
    // PDF drawing transform enlarges to bitmap pixel dimensions. Ask for
    // the rotation-aware logical display rectangle and make the DPI scale
    // explicit. Concatenation order matters: raw PDF -> logical -> pixels.
    let logical = CGRect(x: 0, y: 0, width: w, height: h)
    let scaleX = CGFloat(context.width) / logical.width
    let scaleY = CGFloat(context.height) / logical.height
    diagnostic.logicalDrawingTarget = diagnosticRect(logical)
    diagnostic.bitmapScale = [finite(scaleX), finite(scaleY)]
    guard scaleX.isFinite, scaleY.isFinite, scaleX > 0, scaleY > 0 else { throw PDFProbeFailure.rasterTransform }
    let drawing = page.getDrawingTransform(.cropBox, rect: logical, rotate: 0, preserveAspectRatio: true)
    diagnostic.drawingTransform = diagnosticAffine(drawing)
    context.scaleBy(x: scaleX, y: scaleY)
    diagnostic.scaledCTM = diagnosticAffine(context.ctm)
    context.concatenate(drawing)
    let actualCTM = context.ctm
    let affine = [actualCTM.a, actualCTM.b, actualCTM.c, actualCTM.d, actualCTM.tx, actualCTM.ty]
    diagnostic.fullCTM = diagnosticAffine(actualCTM)
    diagnostic.determinant = finite(actualCTM.a * actualCTM.d - actualCTM.b * actualCTM.c)
    guard affine.allSatisfy({ $0.isFinite }),
          abs(actualCTM.a * actualCTM.d - actualCTM.b * actualCTM.c) > 0.001 else { throw PDFProbeFailure.rasterTransform }
    diagnostic.stage = "corners"
    try checkCorners(actualCTM, drawing: drawing, crop: crop, spec: spec, width: context.width, height: context.height, diagnostic: &diagnostic)
    diagnostic.stage = "raster"
    context.drawPDFPage(page)
    let raster = try snapshot(context)
    let overlap = try checkRaster(raster, authored, spec: spec)
    diagnostic.stage = "complete"
    return (raster, actualCTM, RenderReport(page: spec.page, rotation: rotation, mediaBox: numbers(media),
                                          effectiveCropBox: numbers(crop), pixels: [raster.width, raster.height],
                                          pdfToPixel: affine.map { Double($0) }, markerInkOverlap: overlap))
}

// Preserve partial diagnostics even if the selected page throws before render.
private func recordedRaster(_ page: CGPDFPage, spec: ScanSpec, authored: Raster,
                            diagnostics: inout [RasterDiagnostic]) throws -> (Raster, CGAffineTransform, RenderReport) {
    var diagnostic = RasterDiagnostic(page: spec.page)
    defer { diagnostics.append(diagnostic) }
    return try rasterize(page, spec: spec, authored: authored, diagnostic: &diagnostic)
}

@available(macOS 10.15, *)
private func recognizedB(_ result: VisionProbeResult, raster: Raster, transform: CGAffineTransform,
                         diagnostic: inout RecognitionDiagnostic) throws -> RecognitionPage {
    let spec = scanB
    let scaleX = CGFloat(raster.width) / CGFloat(spec.width)
    let scaleY = CGFloat(raster.height) / CGFloat(spec.height)
    var marks = [[(CGFloat, String)]](repeating: [], count: spec.markers.count)
    var observations: [PDFObservation] = []
    let geometry = result.observations.map { item -> (VisionProbeObservation, CGRect, CGRect, [Int]) in
        // Recognition helper already validates normalized box and confidence.
        let pixel = CGRect(x: CGFloat(item.box[0]) * CGFloat(raster.width),
                           y: CGFloat(item.box[1]) * CGFloat(raster.height),
                           width: CGFloat(item.box[2]) * CGFloat(raster.width),
                           height: CGFloat(item.box[3]) * CGFloat(raster.height))
        let display = CGRect(x: pixel.minX / scaleX, y: CGFloat(spec.height) - pixel.maxY / scaleY,
                             width: pixel.width / scaleX, height: pixel.height / scaleY)
        let displayArea = area(display)
        let overlapAreas = spec.markers.map { area(display.intersection($0.region)) }
        let matches = spec.markers.indices.filter { overlapAreas[$0] >= 0.80 * displayArea }
        diagnostic.observations.append(ObservationDiagnostic(
            text: item.text, confidence: item.confidence, normalizedLowerLeft: item.box,
            pixelLowerLeft: numbers(pixel), displayTopLeft: numbers(display), displayArea: Double(displayArea),
            markerOverlapAreas: overlapAreas.map { Double($0) },
            markerOverlapRatios: overlapAreas.map { displayArea > 0 ? finite($0 / displayArea) : nil },
            matchingMarkerIndices: matches))
        return (item, pixel, display, matches)
    }
    diagnostic.stage = "observation-region"
    for (observationIndex, geometryItem) in geometry.enumerated() {
        let (item, pixel, display, matches) = geometryItem
        diagnostic.failedObservationIndex = observationIndex
        guard area(display) > 0, matches.count == 1, let index = matches.first,
              spec.markers.indices.filter({ $0 != index }).allSatisfy({ area(display.intersection(spec.markers[$0].region)) == 0 })
        else { throw PDFProbeFailure.observationMismatch }
        marks[index].append((display.minX, item.text))
        let corners = [CGPoint(x: pixel.minX, y: pixel.minY), CGPoint(x: pixel.maxX, y: pixel.minY),
                       CGPoint(x: pixel.maxX, y: pixel.maxY), CGPoint(x: pixel.minX, y: pixel.maxY)]
        let raw = corners.map { $0.applying(transform.inverted()) }
        // Independent authored /Rotate 90 + asymmetric CropBox geometry, not the
        // inverse under test. Top-left display (x,y) -> raw PDF (47+y,67+x).
        let expected = corners.map { CGPoint(x: 47 + CGFloat(spec.height) - $0.y / scaleY, y: 67 + $0.x / scaleX) }
        diagnostic.stage = "observation-inverse-geometry"
        guard zip(raw, expected).allSatisfy({ near($0.0, $0.1) }) else { throw PDFProbeFailure.rasterGeometry }
        diagnostic.stage = "observation-region"
        observations.append(PDFObservation(text: item.text, confidence: item.confidence, normalizedLowerLeft: item.box,
                                           pixelLowerLeft: numbers(pixel), displayTopLeft: numbers(display), pdfQuad: raw.map(point)))
    }
    func compact(_ text: String) -> String { text.components(separatedBy: .whitespacesAndNewlines).joined() }
    diagnostic.failedObservationIndex = nil
    diagnostic.stage = "marker-text"
    let ordered = marks.map { $0.sorted { $0.0 < $1.0 } }
    diagnostic.markers = spec.markers.indices.map { index in
        let tokens = ordered[index].map { $0.1 }
        let actual = compact(tokens.joined()), expected = compact(spec.markers[index].text)
        return MarkerDiagnostic(index: index, expectedText: spec.markers[index].text,
                                region: numbers(spec.markers[index].region), actualTokens: tokens,
                                actualCompact: actual, expectedCompact: expected,
                                exactMatch: !tokens.isEmpty && actual == expected)
    }
    for index in spec.markers.indices {
        diagnostic.failedMarkerIndex = index
        let entries = ordered[index]
        guard !entries.isEmpty, compact(entries.map { $0.1 }.joined()) == compact(spec.markers[index].text)
        else { throw PDFProbeFailure.observationMismatch }
    }
    diagnostic.failedMarkerIndex = nil
    diagnostic.stage = "complete"
    return RecognitionPage(page: 2, observations: observations)
}

@main
private struct PDFRecognitionProbe {
    static func main() {
        guard CommandLine.arguments.count == 1 else { exit(2) }
        let os = ProcessInfo.processInfo.operatingSystemVersionString
        var rendered: [RenderReport] = [], attempted: [Int] = [], recognized: [RecognitionPage] = []
        var diagnostics: [RasterDiagnostic] = []
        var recognitionDiagnostic = RecognitionDiagnostic()
        var revision: Int? = nil, supported: [String] = []
        let selected = [2]
        var status = "HOLD", reason: String? = nil
        if #available(macOS 10.15, *) {
            do {
                let capability = try VisionProbeRecognizer.capability()
                revision = capability.revision; supported = capability.languages
                // Vision requires Chinese to be the primary recognition language for mixed Chinese/English text.
                // https://developer.apple.com/documentation/vision/recognizing-text-in-images
                let languages = ["zh-Hans", "en-US"]
                guard languages.allSatisfy({ supported.contains($0) }) else { throw PDFProbeFailure.unsupportedLanguage }
                let a = try authoredRaster(scanA), b = try authoredRaster(scanB)
                let data = syntheticPDF(a: a, b: b)
                guard let provider = CGDataProvider(data: data as CFData), let document = CGPDFDocument(provider),
                      document.numberOfPages == 2, let pageA = document.page(at: 1), let pageB = document.page(at: 2)
                else { throw PDFProbeFailure.fixture }
                let control = try recordedRaster(pageA, spec: scanA, authored: a, diagnostics: &diagnostics)
                rendered.append(control.2)
                let selectedRaster = try recordedRaster(pageB, spec: scanB, authored: b, diagnostics: &diagnostics)
                rendered.append(selectedRaster.2)
                // A is a raster-only control. The helper is invoked exactly once,
                // on B, for the only selected page; no recognition of A takes place.
                guard selected == [2] else { throw PDFProbeFailure.selection }
                attempted.append(2)
                recognitionDiagnostic.stage = "native-recognition"
                recognitionDiagnostic.requestedLanguages = languages
                recognitionDiagnostic.expectedMarkerRegions = scanB.markers.map { numbers($0.region) }
                let output = try VisionProbeRecognizer.recognize(selectedRaster.0.image, languages: languages)
                recognitionDiagnostic.outputRevision = output.revision
                recognitionDiagnostic.outputSupportedLanguages = output.supportedLanguages
                recognitionDiagnostic.stage = "recognizer-capability"
                guard output.revision == revision, output.supportedLanguages == supported else { throw PDFProbeFailure.observationMismatch }
                recognized.append(try recognizedB(output, raster: selectedRaster.0, transform: selectedRaster.1,
                                                  diagnostic: &recognitionDiagnostic))
                guard attempted == selected, recognized.map(\.page) == selected else { throw PDFProbeFailure.selection }
                status = "PASS_NATIVE_PDF_RECOGNITION_ONLY"
            } catch {
                reason = (error as? PDFProbeFailure)?.rawValue ?? "native-api-failed"
            }
        } else {
            reason = "unsupported-macos-version"
        }
        let report = PDFReport(operatingSystem: os, status: status, revision: revision, supportedLanguages: supported,
                               selectedPages: selected, renderedPages: rendered, rasterDiagnostics: diagnostics, recognitionAttemptedPages: attempted,
                               recognitionDiagnostic: recognitionDiagnostic, recognitionPages: recognized, reason: reason)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        guard let bytes = try? encoder.encode(report), let line = String(data: bytes, encoding: .utf8) else { exit(1) }
        print(line)
        exit(status == "PASS_NATIVE_PDF_RECOGNITION_ONLY" ? 0 : 1)
    }
}
#else
#error("The optional native synthetic PDF-input recognition probe requires macOS and the Apple SDK.")
#endif
