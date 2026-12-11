import CoreGraphics
import Foundation
import ImageIO

struct DecodedFrame {
    let cgImage: CGImage
    let sourceSize: CGSize
}

/// Shared by the main-thread fallback and one serial, coalescing lookahead
/// worker. Never hold the lock during file I/O or image decoding.
final class PetFrameCache {
    private struct Key: Hashable {
        let frame: String
        let targetMaxPixelSize: CGFloat
    }

    private let assetRoot: URL
    private let maxSourceDimension: Int
    private let sheetImage: CGImage?
    private let sheetCell: CGSize
    private let lock = NSLock()
    private let queue = DispatchQueue(label: "dafeiyu.frame-decode", qos: .userInitiated)
    private var generation = 0
    private var pending: (generation: Int, keys: [Key])?
    private var workerRunning = false
    private var decoded: [Key: DecodedFrame] = [:]
    private var decodedOrder: [Key] = []
    private static let decodedFrameLimit = 32
    private var frameBytes: [String: Data] = [:]
    private var frameBytesOrder: [String] = []
    private var frameBytesTotal = 0
    private static let compressedFrameCacheBytes = 16 * 1024 * 1024
    static let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!
    static let bitmapInfo = CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue

    init(assetRoot: URL, maxSourceDimension: Int, sheetURL: URL?, sheetCell: CGSize) {
        self.assetRoot = assetRoot
        self.maxSourceDimension = max(1, maxSourceDimension)
        self.sheetCell = sheetCell
        sheetImage = sheetURL.flatMap { url in
            CGImageSourceCreateWithURL(url as CFURL, nil).flatMap {
                CGImageSourceCreateImageAtIndex($0, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary)
            }
        }
    }

    func cancelPrefetch() {
        lock.withLock {
            generation &+= 1
            pending = nil
        }
    }

    func prefetch(_ frames: [String], targetMaxPixelSize: CGFloat) {
        let startWorker = lock.withLock {
            let missing = frames.map { Key(frame: $0, targetMaxPixelSize: targetMaxPixelSize) }
                .filter { decoded[$0] == nil }
            pending = missing.isEmpty ? nil : (generation, missing)
            guard pending != nil, !workerRunning else { return false }
            workerRunning = true
            return true
        }
        if startWorker { queue.async { [weak self] in self?.decodePendingFrames() } }
    }

    private func decodePendingFrames() {
        while let request = lock.withLock({ () -> (generation: Int, keys: [Key])? in
            let request = pending
            pending = nil
            if request == nil { workerRunning = false }
            return request
        }) {
            for key in request.keys {
                guard lock.withLock({ generation == request.generation }) else { break }
                _ = autoreleasepool { decodedFrame(key, generation: request.generation) }
            }
        }
    }

    func frame(_ frame: String, targetMaxPixelSize: CGFloat) -> DecodedFrame? {
        guard !frame.isEmpty else { return nil }
        return autoreleasepool { decodedFrame(Key(frame: frame, targetMaxPixelSize: targetMaxPixelSize)) }
    }

    private func decodedFrame(_ key: Key, generation expected: Int? = nil) -> DecodedFrame? {
        if let cached = lock.withLock({ decoded[key] }) { return cached }
        guard let image = decode(key) else { return nil }
        return lock.withLock {
            guard expected == nil || expected == generation else { return nil }
            if let cached = decoded[key] { return cached }
            if decodedOrder.count >= Self.decodedFrameLimit {
                decoded.removeValue(forKey: decodedOrder.removeFirst())
            }
            decoded[key] = image
            decodedOrder.append(key)
            return image
        }
    }

    private func compressedFrameBytes(for frame: String) -> Data? {
        if let cached = lock.withLock({ frameBytes[frame] }) { return cached }
        // Small WebP files are cheaper to read than to keep individually mapped.
        guard let data = try? Data(contentsOf: assetRoot.appendingPathComponent(frame)) else { return nil }
        guard data.count <= Self.compressedFrameCacheBytes else { return data }
        return lock.withLock {
            if let cached = frameBytes[frame] { return cached }
            if frameBytesTotal + data.count > Self.compressedFrameCacheBytes {
                let drop = max(1, frameBytesOrder.count / 8)
                for evicted in frameBytesOrder.prefix(drop) {
                    frameBytesTotal -= frameBytes.removeValue(forKey: evicted)?.count ?? 0
                }
                frameBytesOrder.removeFirst(min(drop, frameBytesOrder.count))
                while frameBytesTotal + data.count > Self.compressedFrameCacheBytes {
                    frameBytesTotal -= frameBytes.removeValue(forKey: frameBytesOrder.removeFirst())?.count ?? 0
                }
            }
            frameBytes[frame] = data
            frameBytesOrder.append(frame)
            frameBytesTotal += data.count
            return data
        }
    }

    private func decode(_ key: Key) -> DecodedFrame? {
        if let sheet = sheetImage {
            let parts = key.frame.split(separator: ":")
            guard parts.count >= 3, let column = Double(parts[1]), let row = Double(parts[2]),
                  let cell = sheet.cropping(to: CGRect(x: column * sheetCell.width, y: row * sheetCell.height,
                                                        width: sheetCell.width, height: sheetCell.height)) else { return nil }
            return DecodedFrame(cgImage: cell, sourceSize: sheetCell)
        }
        guard let data = compressedFrameBytes(for: key.frame),
              let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int, width > 0, height > 0 else { return nil }
        let maxDimension = max(width, height)
        // The target is measured against the character's widest/tallest
        // canvas, so narrower frames keep their proportional pixel size.
        let limit = max(1, Int(ceil(CGFloat(maxDimension) * key.targetMaxPixelSize / CGFloat(maxSourceDimension))))
        let image: CGImage?
        if limit < maxDimension {
            image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceThumbnailMaxPixelSize: limit,
            ] as CFDictionary)
        } else {
            image = CGImageSourceCreateImageAtIndex(source, 0, nil)
        }
        guard let image = image,
              let context = CGContext(data: nil, width: image.width, height: image.height,
                                      bitsPerComponent: 8, bytesPerRow: 0,
                                      space: Self.colorSpace, bitmapInfo: Self.bitmapInfo) else { return nil }
        context.setBlendMode(.copy)
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        guard let decoded = context.makeImage() else { return nil }
        return DecodedFrame(cgImage: decoded, sourceSize: CGSize(width: width, height: height))
    }
}
