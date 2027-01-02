// Compile/run only on a disposable macOS test runner. Inputs are generated in memory.
#if os(macOS)
import CoreGraphics
import CoreText
import Darwin
import Foundation

private enum ProbeFailure: Error { case fixture, mismatch, unsupported }

private struct Report: Encodable {
    let mode = "native-vision-image-probe-only"
    let pdfTextLayer = "NOT_VERIFIED"
    let appIntegration = "NOT_VERIFIED"
    let operatingSystem: String
    let status: String
    let revision: Int?
    let supportedLanguages: [String]
    let english: String
    let chinese: String
    let unsupportedLanguageRejected: Bool
    let reason: String?

    enum CodingKeys: String, CodingKey {
        case mode, pdfTextLayer, appIntegration, operatingSystem, status, revision, supportedLanguages, english, chinese, unsupportedLanguageRejected, reason
    }
}

private func emit(_ report: Report, code: Int32) -> Never {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    if let data = try? encoder.encode(report), let line = String(data: data, encoding: .utf8) {
        print(line)
    } else {
        exit(1)
    }
    exit(code)
}

private func syntheticImage(_ text: String, fontName: String) throws -> CGImage {
    let width = 1600, height = 360
    guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                  bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { throw ProbeFailure.fixture }
    context.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: CGFloat(width), height: CGFloat(height)))
    let font = CTFontCreateWithName(fontName as CFString, 74, nil)
    let attributes: [NSAttributedString.Key: Any] = [
        NSAttributedString.Key(kCTFontAttributeName as String): font,
        NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray: 0, alpha: 1)
    ]
    let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes) as CFAttributedString)
    let lineWidth = CTLineGetTypographicBounds(line, nil, nil, nil)
    guard lineWidth > 0, lineWidth < Double(width - 200) else { throw ProbeFailure.fixture }
    context.textMatrix = .identity
    // Unequal top/bottom margins allow the smoke check to catch a vertically flipped result.
    context.textPosition = CGPoint(x: 100, y: 80)
    CTLineDraw(line, context)
    guard let image = context.makeImage() else { throw ProbeFailure.fixture }
    return image
}

@available(macOS 10.15, *)
private func check(_ result: VisionProbeResult, expected: String) throws {
    // The fixture contains one line; allow multiple actual observations, but no missing glyphs.
    let joined = result.observations.map(\.text).joined(separator: "")
        .components(separatedBy: .whitespacesAndNewlines).joined()
    let wanted = expected.components(separatedBy: .whitespacesAndNewlines).joined()
    guard joined == wanted, !result.observations.isEmpty,
          result.observations.allSatisfy({ $0.box[0] > 0.03 && $0.box[0] < 0.9 && $0.box[1] > 0.05 && $0.box[1] < 0.45 && $0.box[1] + $0.box[3] < 0.65 }) else {
        throw ProbeFailure.mismatch
    }
}

@available(macOS 10.15, *)
private func run() -> Never {
    var revision: Int? = nil
    var languages: [String] = []
    var english = "NOT_VERIFIED", chinese = "NOT_VERIFIED", rejected = false
    let os = ProcessInfo.processInfo.operatingSystemVersionString
    do {
        let capability = try VisionProbeRecognizer.capability()
        revision = capability.revision; languages = capability.languages
        guard languages.contains("en-US") else { throw ProbeFailure.unsupported }
        let englishText = "FAROPDF VISION TEST 4827"
        let englishImage = try syntheticImage(englishText, fontName: "Menlo")
        do {
            _ = try VisionProbeRecognizer.recognize(englishImage, languages: ["not-a-supported-language"])
            throw ProbeFailure.mismatch
        } catch VisionProbeError.unsupportedLanguage { rejected = true }
        try check(VisionProbeRecognizer.recognize(englishImage, languages: ["en-US"]), expected: englishText)
        english = "PASS"
        // No claim that every macOS/revision supports Simplified Chinese.
        guard languages.contains("zh-Hans") else {
            chinese = "UNSUPPORTED"
            throw ProbeFailure.unsupported
        }
        let chineseText = "合成证据测试文字"
        let chineseImage = try syntheticImage(chineseText, fontName: "PingFangSC-Regular")
        try check(VisionProbeRecognizer.recognize(chineseImage, languages: ["zh-Hans"]), expected: chineseText)
        chinese = "PASS"
        emit(Report(operatingSystem: os, status: "PASS_IMAGE_ONLY", revision: revision, supportedLanguages: languages,
                    english: english, chinese: chinese, unsupportedLanguageRejected: rejected, reason: nil), code: 0)
    } catch {
        let reason: String
        switch error {
        case ProbeFailure.fixture: reason = "synthetic-fixture-failed"
        case ProbeFailure.mismatch: reason = "observation-mismatch"
        case ProbeFailure.unsupported: reason = "required-language-unsupported"
        case VisionProbeError.unsupportedLanguage: reason = "recognizer-rejected-language"
        case VisionProbeError.invalidObservation: reason = "invalid-observation"
        default: reason = "native-api-failed"
        }
        emit(Report(operatingSystem: os, status: "HOLD", revision: revision, supportedLanguages: languages,
                    english: english, chinese: chinese, unsupportedLanguageRejected: rejected, reason: reason), code: 1)
    }
}

if CommandLine.arguments.count != 1 { exit(2) }
if #available(macOS 10.15, *) {
    run()
} else {
    emit(Report(operatingSystem: ProcessInfo.processInfo.operatingSystemVersionString, status: "HOLD", revision: nil,
                supportedLanguages: [], english: "UNSUPPORTED", chinese: "UNSUPPORTED", unsupportedLanguageRejected: false, reason: "unsupported-macos-version"), code: 1)
}
#else
#error("此原生合成探针仅支持 macOS；其他平台不编译、不提供 Vision 引擎。")
#endif
