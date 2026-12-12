import Foundation
import QuickLookThumbnailing
import ImageIO
import UniformTypeIdentifiers

// Usage: tidystage-qlthumb <inputPath> <outputJpegPath> [maxDim]
guard CommandLine.arguments.count >= 3 else {
    fputs("Usage: tidystage-qlthumb <inputPath> <outputJpegPath> [maxDim]\n", stderr)
    exit(2)
}

let inputPath = CommandLine.arguments[1]
let outputPath = CommandLine.arguments[2]
let maxDim = Double(CommandLine.arguments.count >= 4 ? (Double(CommandLine.arguments[3]) ?? 1200) : 1200)
let clampedDim = max(64, min(2400, maxDim))

let inputURL = URL(fileURLWithPath: inputPath)
let outputURL = URL(fileURLWithPath: outputPath)

let request = QLThumbnailGenerator.Request(
    fileAt: inputURL,
    size: CGSize(width: clampedDim, height: clampedDim),
    scale: 1.0,
    representationTypes: .thumbnail
)

let semaphore = DispatchSemaphore(value: 0)
var resultCode: Int32 = 1

QLThumbnailGenerator.shared.generateBestRepresentation(for: request) { representation, error in
    defer { semaphore.signal() }

    guard let rep = representation else {
        let msg = error?.localizedDescription ?? "No thumbnail available"
        fputs("QLThumbnailGenerator failed: \(msg)\n", stderr)
        resultCode = 1
        return
    }

    let cgImage = rep.cgImage
    guard let destination = CGImageDestinationCreateWithURL(
        outputURL as CFURL,
        UTType.jpeg.identifier as CFString,
        1,
        nil
    ) else {
        fputs("Failed to create JPEG destination\n", stderr)
        resultCode = 1
        return
    }

    let options: [CFString: Any] = [
        kCGImageDestinationLossyCompressionQuality: 0.86
    ]
    CGImageDestinationAddImage(destination, cgImage, options as CFDictionary)

    if CGImageDestinationFinalize(destination) {
        resultCode = 0
    } else {
        fputs("Failed to finalize JPEG output\n", stderr)
        resultCode = 1
    }
}

if semaphore.wait(timeout: .now() + 4.5) == .timedOut {
    fputs("QLThumbnailGenerator timed out\n", stderr)
    exit(3)
}

exit(resultCode)
