// #146 Native recognition probe, not the application provider or a bundled binary.
#if os(macOS)
import CoreGraphics
import Foundation
import ImageIO
import Vision

@available(macOS 10.15, *)
struct VisionProbeObservation: Codable {
    let text: String
    let confidence: Float
    // x, y, width, height in upright image's normalized lower-left coordinates.
    let box: [Double]
}

@available(macOS 10.15, *)
struct VisionProbeResult: Codable {
    let revision: Int
    let supportedLanguages: [String]
    let observations: [VisionProbeObservation]
}

@available(macOS 10.15, *)
enum VisionProbeError: Error {
    case unsupportedLanguage
    case invalidObservation
}

@available(macOS 10.15, *)
enum VisionProbeRecognizer {
    private static func makeRequest() -> VNRecognizeTextRequest {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        return request
    }

    private static func languages(for request: VNRecognizeTextRequest) throws -> [String] {
        if #available(macOS 12.0, *) {
            return try request.supportedRecognitionLanguages().sorted()
        }
        return try VNRecognizeTextRequest.supportedRecognitionLanguages(
            for: request.recognitionLevel, revision: request.revision
        ).sorted()
    }

    static func capability() throws -> (revision: Int, languages: [String]) {
        let request = makeRequest()
        return (request.revision, try languages(for: request))
    }

    // Only an explicitly supplied, already-upright image. No file/URL/model loading.
    static func recognize(_ image: CGImage, languages requested: [String]) throws -> VisionProbeResult {
        let request = makeRequest()
        let supported = try languages(for: request)
        guard !requested.isEmpty, Set(requested).count == requested.count,
              requested.allSatisfy({ supported.contains($0) }) else {
            throw VisionProbeError.unsupportedLanguage
        }
        request.recognitionLanguages = requested
        try VNImageRequestHandler(cgImage: image, orientation: .up, options: [:]).perform([request])
        let observations = try (request.results ?? []).map { observation -> VisionProbeObservation in
            guard let candidate = observation.topCandidates(1).first,
                  !candidate.string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                throw VisionProbeError.invalidObservation
            }
            let rectangle = observation.boundingBox
            let box = [Double(rectangle.origin.x), Double(rectangle.origin.y), Double(rectangle.width), Double(rectangle.height)]
            guard candidate.confidence.isFinite, (0...1).contains(candidate.confidence),
                  box.allSatisfy({ $0.isFinite }), box[0] >= 0, box[1] >= 0, box[2] > 0, box[3] > 0,
                  box[0] + box[2] <= 1, box[1] + box[3] <= 1 else {
                throw VisionProbeError.invalidObservation
            }
            return VisionProbeObservation(text: candidate.string, confidence: candidate.confidence, box: box)
        }
        return VisionProbeResult(revision: request.revision, supportedLanguages: supported, observations: observations)
    }
}
#endif
