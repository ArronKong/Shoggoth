// Local-only attachment inspection. Input/output use inherited pipes; raw OCR
// and frames are never written to a temporary file or sent to a network service.
import Foundation
import Vision
import PDFKit
import AppKit
import AVFoundation
import Speech
import ImageIO
import ScreenCaptureKit

enum Failure: String, Error { case invalid = "SECRET_MEDIA_INVALID", unavailable = "SECRET_MEDIA_UNAVAILABLE", capacity = "SECRET_MEDIA_CAPACITY", speech = "SECRET_MEDIA_SPEECH_UNAVAILABLE" }
struct Block: Codable { let text: String; let confidence: Float; let box: [Double] }
struct Page { let image: CGImage; let blocks: [Block] }
func line(_ object: Any) throws {
    let data = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10]))
}
func input() throws -> [String: Any] {
    guard let text = readLine(), text.utf8.count <= 72 * 1024 * 1024,
          let data = text.data(using: .utf8), let value = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw Failure.invalid }
    return value
}
func inspect(_ image: CGImage, preferringChinese: Bool = false) throws -> Page {
    guard image.width > 0, image.height > 0, image.width * image.height <= 32_000_000 else { throw Failure.capacity }
    let request = VNRecognizeTextRequest(); request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    let supported = try request.supportedRecognitionLanguages()
    let languages = preferringChinese ? ["zh-Hans", "zh-Hant", "en-US"] : ["en-US", "zh-Hans", "zh-Hant"]
    request.recognitionLanguages = languages.filter { supported.contains($0) }
    try VNImageRequestHandler(cgImage: image).perform([request])
    let blocks = (request.results ?? []).compactMap { observation -> Block? in
        guard let candidate = observation.topCandidates(1).first else { return nil }
        let r = observation.boundingBox
        return Block(text: candidate.string, confidence: candidate.confidence, box: [r.minX, r.minY, r.width, r.height])
    }
    guard blocks.count <= 4096 else { throw Failure.capacity }
    return Page(image: image, blocks: blocks)
}
func rasterPDF(_ page: PDFPage) throws -> CGImage {
    let bounds = page.bounds(for: .mediaBox)
    guard bounds.width > 0, bounds.height > 0 else { throw Failure.invalid }
    let scale = min(2, 3000 / max(bounds.width, bounds.height))
    guard let context = CGContext(data: nil, width: Int(ceil(bounds.width * scale)), height: Int(ceil(bounds.height * scale)), bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { throw Failure.invalid }
    context.setFillColor(CGColor(gray: 1, alpha: 1)); context.fill(CGRect(x: 0, y: 0, width: context.width, height: context.height))
    context.scaleBy(x: scale, y: scale); context.translateBy(x: -bounds.minX, y: -bounds.minY)
    page.draw(with: .mediaBox, to: context)
    guard let image = context.makeImage() else { throw Failure.invalid }; return image
}
func speech(_ url: URL, locale: String) throws -> String {
    // Never ask for network fallback. Authorization is requested by the app's
    // explicit local-transcription control, not as a side effect of a tool call.
    guard SFSpeechRecognizer.authorizationStatus() == .authorized,
          let recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale)),
          recognizer.supportsOnDeviceRecognition, recognizer.isAvailable else { throw Failure.speech }
    let request = SFSpeechURLRecognitionRequest(url: url)
    request.requiresOnDeviceRecognition = true; request.shouldReportPartialResults = false
    var result: String?; var failed = false
    let task = recognizer.recognitionTask(with: request) { response, error in
        if let response, response.isFinal { result = response.bestTranscription.formattedString }
        if error != nil { failed = true }
    }
    defer { task.cancel() }
    let deadline = Date().addingTimeInterval(90)
    while result == nil && !failed && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.025)) }
    guard let result, !failed else { throw Failure.speech }; return result
}
func masked(_ page: Page, indices: [Int]) throws -> CGImage {
    guard let context = CGContext(data: nil, width: page.image.width, height: page.image.height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { throw Failure.invalid }
    context.draw(page.image, in: CGRect(x: 0, y: 0, width: context.width, height: context.height))
    context.setFillColor(CGColor(gray: 0, alpha: 1))
    for index in indices {
        guard page.blocks.indices.contains(index) else { throw Failure.invalid }
        let b = page.blocks[index].box
        // Cover the entire recognized line, with padding for glyph overhangs.
        let rect = CGRect(x: b[0] * Double(context.width), y: b[1] * Double(context.height), width: b[2] * Double(context.width), height: b[3] * Double(context.height)).insetBy(dx: -8, dy: -8)
        context.fill(rect)
    }
    guard let image = context.makeImage() else { throw Failure.invalid }; return image
}

// Large Imagine references may still exceed the byte budget at the lowest
// JPEG quality. Resize only after OCR and masking, using the same framing.
func boundedJPEG(_ source: CGImage, limit: Int) throws -> Data {
    guard limit > 0 else { throw Failure.capacity }
    var image = source
    while true {
        let bitmap = NSBitmapImageRep(cgImage: image)
        for quality in [0.85, 0.70, 0.55, 0.40, 0.25] {
            if let data = bitmap.representation(using: .jpeg, properties: [.compressionFactor: quality]), data.count <= limit { return data }
        }
        let width = max(1, image.width * 3 / 4), height = max(1, image.height * 3 / 4)
        guard width < image.width || height < image.height else { throw Failure.capacity }
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { throw Failure.unavailable }
        context.interpolationQuality = .high
        context.draw(source, in: CGRect(x: 0, y: 0, width: width, height: height))
        guard let resized = context.makeImage() else { throw Failure.unavailable }
        image = resized
    }
}
// Private desktop command. The default media inspector cannot select or
// capture windows. Each invocation ends before the next question is accepted.
@available(macOS 13.0, *)
final class SingleFrame: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    var continuation: CheckedContinuation<CGImage, Error>?
    let lock = NSLock()
    func finish(_ result: Result<CGImage, Error>) {
        lock.lock()
        let receiver = continuation
        continuation = nil
        lock.unlock()
        receiver?.resume(with: result)
    }
    func stream(_ stream: SCStream, didStopWithError error: Error) { finish(.failure(error)) }
    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sample.isValid,
              let info = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              info.first?[.status] as? Int == SCFrameStatus.complete.rawValue,
              let buffer = sample.imageBuffer else { return }
        let frame = CIImage(cvPixelBuffer: buffer)
        if let image = CIContext().createCGImage(frame, from: frame.extent) { finish(.success(image)) }
    }
    func capture(_ filter: SCContentFilter, _ config: SCStreamConfiguration) async throws -> CGImage {
        if #available(macOS 14.0, *) {
            return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        }
        let stream = SCStream(filter: filter, configuration: config, delegate: self)
        try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: .global(qos: .userInitiated))
        let image: CGImage = try await withCheckedThrowingContinuation { receiver in
            lock.lock()
            continuation = receiver
            lock.unlock()
            stream.startCapture { error in if let error { self.finish(.failure(error)) } }
        }
        try await stream.stopCapture()
        return image
    }
}

// Read only the AX window with the same owner AND frame as the capture.
// Never hand a browser URL, accessibility tree or address bar to the caller.
@available(macOS 13.0, *)
func companionWindowEvidence(_ front: SCWindow, _ request: [String: Any], _ result: inout [String: Any]) {
    guard let pid = front.owningApplication?.processID, pid != getppid(), AXIsProcessTrusted(),
          request["expectURL"] != nil || request["locate"] as? String == "@close" || request["guide"] as? Bool == true else { return }
    func read(_ item: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(item, name as CFString, &value) == .success else { return nil }
        return value
    }
    func rect(_ item: AXUIElement) -> CGRect? {
        var p = CGPoint.zero, s = CGSize.zero
        guard let pos = read(item, kAXPositionAttribute), let size = read(item, kAXSizeAttribute),
              CFGetTypeID(pos) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID(),
              AXValueGetValue(pos as! AXValue, .cgPoint, &p), AXValueGetValue(size as! AXValue, .cgSize, &s) else { return nil }
        return CGRect(origin: p, size: s)
    }
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.35)
    guard let windows = read(app, kAXWindowsAttribute) as? [AXUIElement] else { return }
    let candidates = windows.filter { rect($0) == front.frame }
    guard candidates.count == 1, let window = candidates.first else { return }
    if request["locate"] as? String == "@close",
       let close = read(window, kAXCloseButtonAttribute), CFGetTypeID(close) == AXUIElementGetTypeID(),
       let button = rect(close as! AXUIElement), !button.isEmpty, front.frame.contains(button) {
        result["labelPoint"] = [button.midX, button.midY]
    }
    // Guidance only. Read visible control names, never values, and refuse an
    // ambiguous or unfinished search. A marker cannot be converted into input.
    if request["guide"] as? Bool == true, let label = request["locate"] as? String,
       !label.isEmpty, label.count <= 120, label != "@close" {
        let aliases = ["设置": ["设置", "Settings", "偏好设置", "Preferences"],
                       "主页": ["主页", "首页", "Home"], "搜索框": ["搜索框", "搜索", "Search"]]
        let names = aliases[label] ?? [label]
        let end = ProcessInfo.processInfo.systemUptime + 0.45
        var pending = [window], seen = Set<AXUIElement>(), matches = [CGRect]()
        while !pending.isEmpty && seen.count < 512 && ProcessInfo.processInfo.systemUptime < end {
            let item = pending.removeFirst()
            guard seen.insert(item).inserted else { continue }
            let role = read(item, kAXRoleAttribute) as? String ?? ""
            if ["AXButton", "AXLink", "AXMenuButton", "AXPopUpButton", "AXCheckBox", "AXRadioButton",
                "AXTextField", "AXSearchField", "AXTab"].contains(role),
               [kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute].contains(where: { key in
                   guard let text = read(item, key) as? String else { return false }
                   return names.contains { text.localizedCaseInsensitiveCompare($0) == .orderedSame }
               }), let bounds = rect(item), !bounds.isEmpty, front.frame.contains(bounds) {
                if !matches.contains(bounds) { matches.append(bounds) }
                if matches.count > 1 { break }
            }
            if let children = read(item, kAXChildrenAttribute) as? [AXUIElement] {
                if pending.count + children.count > 512 { return }
                pending.append(contentsOf: children)
            }
        }
        if pending.isEmpty && matches.count == 1 {
            result["labelPoint"] = [matches[0].midX, matches[0].midY]
        }
    }
    if let target = request["expectURL"] as? String, let expected = URLComponents(string: target),
       let document = read(window, kAXDocumentAttribute) as? String, let actual = URLComponents(string: document),
       let host = expected.host, actual.host?.lowercased() == host.lowercased(),
       actual.scheme == expected.scheme, actual.port == expected.port,
       (actual.path.isEmpty ? "/" : actual.path) == (expected.path.isEmpty ? "/" : expected.path),
       (expected.queryItems ?? []).allSatisfy({ actual.queryItems?.contains($0) == true }) {
        result["urlMatched"] = true
    }
}

@available(macOS 13.0, *)
func companion(_ request: [String: Any]) async throws {
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    let visibleWindows = content.windows.filter { $0.windowLayer == 0 && $0.frame.width >= 48 && $0.frame.height >= 48
        && $0.owningApplication != nil && $0.windowID != request["panel"] as? UInt32 }
    let windows = visibleWindows.filter { $0.owningApplication?.processID != getppid() }
    func key(_ window: SCWindow) -> String { "window:\(window.windowID):\(window.owningApplication!.processID)" }
    if request["action"] as? String == "list" {
        let rows = windows.prefix(128).map { window in
            ["id": key(window), "app": String(window.owningApplication!.applicationName.prefix(80)),
             "title": String((window.title ?? "").prefix(120))]
        }
        try line(["windows": rows]); return
    }
    guard request["action"] as? String == "capture", let source = request["id"] as? String else { throw Failure.invalid }
    let filter: SCContentFilter
    let frame: CGRect
    if let window = windows.first(where: { key($0) == source }) {
        filter = SCContentFilter(desktopIndependentWindow: window)
        frame = window.frame
    } else if let display = content.displays.first(where: { "screen:\($0.displayID)" == source }),
              let panel = request["panel"] as? UInt32, panel > 0 {
        let excluded = content.windows.filter { $0.windowID == panel && $0.owningApplication?.processID == getppid() }
        guard !excluded.isEmpty else { throw Failure.unavailable }
        filter = SCContentFilter(display: display, excludingWindows: excluded)
        frame = display.frame
    } else { try line(["error": "source"]); return }
    let config = SCStreamConfiguration()
    let compact = request["compactJPEG"] as? Bool == true
    let scale = min(2, (compact ? 1280 : 1920) / max(frame.width, frame.height))
    config.width = max(2, Int(frame.width * scale))
    config.height = max(2, Int(frame.height * scale))
    config.showsCursor = false
    config.capturesAudio = false
    config.queueDepth = 3
    if #available(macOS 14.0, *) { config.ignoreShadowsSingleWindow = true }
    let metadataOnly = request["metadataOnly"] as? Bool == true
    let image = metadataOnly ? nil : try await SingleFrame().capture(filter, config)
    // Live accepts text only. Read the same capture in memory, before JPEG
    // compression. Keep the JPEG local in case this turn needs the agent.
    var result: [String: Any] = ["frame": [frame.minX, frame.minY, frame.width, frame.height]]
    if request["resolveTarget"] as? Bool == true {
        // Get front-to-back order independently from the floating panel's focus.
        // Exclude fully covered windows. Omit a title when its bar is occluded.
        let order = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
            as? [[String: Any]] ?? []
        var covered: [CGRect] = []
        var visible: [[String: String]] = []
        var front: SCWindow?
        for item in order {
            guard let id = item[kCGWindowNumber as String] as? UInt32,
                  let window = visibleWindows.first(where: { $0.windowID == id }),
                  let owner = window.owningApplication,
                  (source.hasPrefix("screen:") || key(window) == source) else { continue }
            let rect = window.frame.intersection(frame)
            guard rect.width >= 24, rect.height >= 24 else { continue }
            func exposed(_ p: CGPoint) -> Bool { rect.contains(p) && !covered.contains { $0.contains(p) } }
            let titleVisible = exposed(CGPoint(x: window.frame.midX, y: window.frame.minY + 14))
            let showing = titleVisible || [CGFloat(0.05), 0.5, 0.95].contains { x in
                [CGFloat(0.05), 0.5, 0.95].contains { y in
                    exposed(CGPoint(x: rect.minX + x * rect.width, y: rect.minY + y * rect.height))
                }
            }
            covered.append(rect)
            guard showing else { continue }
            if front == nil { front = window }
            var entry = ["app": String(owner.applicationName.prefix(80))]
            if titleVisible, let title = window.title, title.count <= 160 { entry["title"] = title }
            visible.append(entry)
            if visible.count == 20 { break }
        }
        result["windows"] = visible
        if let watch = request["watch"] as? [String: Any], let pid = watch["pid"] as? Int32,
           let id = watch["windowId"] as? UInt32 {
            result["windowVisible"] = order.contains {
                $0[kCGWindowNumber as String] as? UInt32 == id && $0[kCGWindowOwnerPID as String] as? Int32 == pid
            }
        }
        if let front, let owner = front.owningApplication, owner.processID == getppid() {
            // A visible main window obscures the app behind it. Do not silently
            // promote that app to the current target or allow self-automation.
            result["ownWindow"] = true
        } else if let front, let owner = front.owningApplication {
            result["focus"] = ["id": owner.bundleIdentifier, "pid": owner.processID, "windowId": front.windowID] as [String: Any]
            let area = front.frame.intersection(frame)
            result["frontBounds"] = [area.minX, area.minY, area.width, area.height]
            companionWindowEvidence(front, request, &result)
            // Locate a requested label only in the top window. Never return OCR
            // text, password values or a guessed match from the rest of the screen.
            if let image, result["labelPoint"] == nil, let label = request["locate"] as? String, label != "@close", !label.isEmpty, label.count <= 120 {
                // Vision can interpret a short Chinese label as Latin glyphs
                // when English is first. Leave ordinary media inspection alone.
                let chinese = label.range(of: #"\p{Han}"#, options: .regularExpression) != nil
                // Scope local Vision to the target window. A second copy of
                // the same word in another app is neither a hit nor a conflict.
                // Convert top-left pixels back to desktop points after cropping.
                let sx = CGFloat(image.width) / frame.width, sy = CGFloat(image.height) / frame.height
                let crop = CGRect(x: (area.minX - frame.minX) * sx, y: (area.minY - frame.minY) * sy,
                                  width: area.width * sx, height: area.height * sy).integral
                    .intersection(CGRect(x: 0, y: 0, width: image.width, height: image.height))
                if let region = image.cropping(to: crop) {
                    let matches = try inspect(region, preferringChinese: chinese).blocks.filter { block in
                        block.text.localizedCaseInsensitiveCompare(label) == .orderedSame
                    }
                    if matches.count == 1 && matches[0].confidence >= 0.8 {
                        let b = matches[0].box
                        let px = crop.minX + (b[0] + b[2] / 2) * crop.width
                        let py = crop.minY + (1 - b[1] - b[3] / 2) * crop.height
                        let p = CGPoint(x: frame.minX + px / sx, y: frame.minY + py / sy)
                        if area.contains(p) { result["labelPoint"] = [p.x, p.y] }
                    }
                }
            }
        }
        if let handler = NSWorkspace.shared.urlForApplication(toOpen: URL(string: "https://example.org")!),
           let bundle = Bundle(url: handler)?.bundleIdentifier {
            result["browser"] = bundle
        }
    }
    if request["pointOnly"] as? Bool == true {
        // The private Service needs only a fresh location after driver startup.
        // No screenshot, list of window titles or OCR transcript crosses this pipe.
        try line(result.filter { $0.key == "focus" || $0.key == "labelPoint" })
        return
    }
    guard let image else { try line(result); return }
    if request["readText"] as? Bool == true {
        result["screenText"] = try inspect(image).blocks.map(\.text).joined(separator: "\n")
    }
    // A tiny local luminance grid lets the host distinguish scrolling from
    // a blinking caret. Never include it in the attachment or model payload.
    if request["compareFrames"] as? Bool == true {
        let w = 144, h = 108
        var samples = [UInt8](repeating: 0, count: w * h)
        let ok = samples.withUnsafeMutableBytes { bytes -> Bool in
            guard let thumb = CGContext(data: bytes.baseAddress, width: w, height: h, bitsPerComponent: 8,
                                        bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(),
                                        bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
            thumb.interpolationQuality = .high
            thumb.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
            return true
        }
        if ok { result["luma"] = Data(samples).base64EncodedString() }
    }
    // Qwen accepts at most 256 KB after base64 encoding.
    let jpeg = try boundedJPEG(image, limit: (compact ? 180 : 768) * 1024)
    result["data"] = jpeg.base64EncodedString()
    try line(result)
}

func microphoneBuffer(_ data: Data) throws -> AVAudioPCMBuffer {
    // AudioWorklet emits mono signed 16-bit little-endian samples at 24 kHz.
    guard data.count >= 4800, data.count <= 24_000 * 2 * 60, data.count % 2 == 0,
          let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24_000, channels: 1, interleaved: false),
          let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(data.count / 2)),
          let channel = buffer.int16ChannelData?[0] else { throw Failure.invalid }
    buffer.frameLength = buffer.frameCapacity
    data.copyBytes(to: UnsafeMutableRawBufferPointer(start: channel, count: data.count))
    return buffer
}

@available(macOS 26.0, *)
func transcribeInstalled(_ audio: AVAudioPCMBuffer, locale: Locale) async throws -> String? {
    guard SpeechTranscriber.isAvailable,
          let language = await SpeechTranscriber.supportedLocale(equivalentTo: locale),
          await SpeechTranscriber.installedLocales.contains(language) else { return nil }
    let module = SpeechTranscriber(locale: language, preset: .transcription)
    guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]),
          let converter = AVAudioConverter(from: audio.format, to: format) else { return nil }
    let frames = ceil(Double(audio.frameLength) * format.sampleRate / audio.format.sampleRate)
    guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames) + 1024) else { return nil }
    var supplied = false
    var error: NSError?
    let status = converter.convert(to: converted, error: &error) { _, flag in
        if supplied { flag.pointee = .endOfStream; return nil }
        supplied = true
        flag.pointee = .haveData
        return audio
    }
    guard status != .error, converted.frameLength > 0 else { return nil }
    let analyzer = SpeechAnalyzer(modules: [module])
    let inputs = AsyncStream<AnalyzerInput> { stream in
        stream.yield(AnalyzerInput(buffer: converted))
        stream.finish()
    }
    let result = Task<String, Error> {
        var text = ""
        for try await value in module.results where value.isFinal {
            text += String(value.text.characters)
        }
        return text
    }
    do {
        try await analyzer.start(inputSequence: inputs)
        try await analyzer.finalizeAndFinishThroughEndOfInput()
        return try await result.value
    } catch {
        result.cancel()
        await analyzer.cancelAndFinishNow()
        throw error
    }
}

// This command receives just one utterance via a private pipe. In particular,
// do not pass /dev/fd paths to a framework which can reopen URLs out of process.
func dictateMicrophone(_ language: String) async throws {
    let limit = 24_000 * 2 * 60
    var data = Data()
    while let chunk = try FileHandle.standardInput.read(upToCount: 65_536), !chunk.isEmpty {
        guard data.count + chunk.count <= limit else { throw Failure.capacity }
        data.append(chunk)
    }
    let buffer = try microphoneBuffer(data)
    let locale = Locale(identifier: language)
    guard SFSpeechRecognizer.authorizationStatus() == .authorized else {
        try line(["error": "VOICE_DICTATION"]); return
    }
    if #available(macOS 26.0, *), let text = try? await transcribeInstalled(buffer, locale: locale) {
        try line(["transcript": text]); return
    }
    // Older Macs and languages not installed for SpeechAnalyzer can use the
    // on-device dictation engine. Neither path downloads a model or sends audio.
    guard let recognizer = SFSpeechRecognizer(locale: locale), recognizer.supportsOnDeviceRecognition else {
        try line(["error": "VOICE_OFFLINE"]); return
    }
    guard recognizer.isAvailable else { throw Failure.speech }
    let request = SFSpeechAudioBufferRecognitionRequest()
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = false
    let task = recognizer.recognitionTask(with: request) { result, error in
        if let result, result.isFinal {
            try? line(["transcript": result.bestTranscription.formattedString])
        } else if let error = error as NSError? {
            switch (error.domain, error.code) {
            case ("kAFAssistantErrorDomain", 1110): try? line(["transcript": ""])
            case ("kAFAssistantErrorDomain", 1700): try? line(["error": "VOICE_DICTATION"])
            case ("kLSRErrorDomain", 102): try? line(["error": "VOICE_OFFLINE"])
            case ("kLSRErrorDomain", 201): try? line(["error": "VOICE_DICTATION_DISABLED"])
            default: try? line(["error": "VOICE_TRANSCRIBE"])
            }
        } else { return }
        exit(0)
    }
    request.append(buffer)
    request.endAudio()
    try await Task.sleep(nanoseconds: 60_000_000_000)
    task.cancel()
    throw Failure.speech
}

if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--companion-dictate" {
    Task {
        do { try await dictateMicrophone(CommandLine.arguments[2]) }
        catch { try? line(["error": "VOICE_TRANSCRIBE"]) }
        exit(0)
    }
    dispatchMain()
}

if CommandLine.arguments.dropFirst().elementsEqual(["--companion"]) {
    if #available(macOS 13.0, *) {
        // ScreenCaptureKit needs an initialized WindowServer connection on
        // the main thread even though this helper has no windows of its own.
        let application = NSApplication.shared
        application.setActivationPolicy(.prohibited)
        Task {
            do { try await companion(input()); exit(0) }
            catch { try? line(["error": "capture"]); exit(1) }
        }
        application.run()
    }
    exit(1)
}

func main() throws {
    let request = try input()
    if request["action"] as? String == "requestSpeechPermission" {
        var finished = false
        SFSpeechRecognizer.requestAuthorization { _ in DispatchQueue.main.async { finished = true } }
        let deadline = Date().addingTimeInterval(110)
        while !finished && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.025)) }
        guard finished else { throw Failure.speech }
    }
    if ["capabilities", "requestSpeechPermission"].contains(request["action"] as? String ?? "") {
        let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
        let status: String
        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized: status = "authorized"
        case .denied: status = "denied"
        case .restricted: status = "restricted"
        case .notDetermined: status = "not-determined"
        @unknown default: status = "unavailable"
        }
        try line(["version": 1, "ocr": true, "speechAuthorized": SFSpeechRecognizer.authorizationStatus() == .authorized,
                  "speechOnDevice": recognizer?.supportsOnDeviceRecognition == true, "speechStatus": status]); return
    }
    guard request["version"] as? Int == 1, let mime = request["mimeType"] as? String else { throw Failure.invalid }
    let inline = (request["data"] as? String).flatMap { Data(base64Encoded: $0) }
    let source = request["path"] as? String
    guard (inline != nil) != (source != nil), source == nil || source!.hasPrefix("/"),
          inline == nil || inline!.count <= 50 * 1024 * 1024 else { throw Failure.invalid }
    let url = source.map { URL(fileURLWithPath: $0) }
    var pages: [Page] = []; var transcript = ""
    if mime == "application/pdf" {
        guard let document = inline.flatMap({ PDFDocument(data: $0) }) ?? url.flatMap({ PDFDocument(url: $0) }), !document.isLocked, document.pageCount > 0,
              document.pageCount <= 64 else { throw Failure.capacity }
        for index in 0..<document.pageCount {
            guard let page = document.page(at: index) else { throw Failure.invalid }
            pages.append(try inspect(rasterPDF(page)))
        }
    } else if mime.hasPrefix("image/") {
        guard let source = inline.flatMap({ CGImageSourceCreateWithData($0 as CFData, nil) })
            ?? url.flatMap({ CGImageSourceCreateWithURL($0 as CFURL, nil) }) else { throw Failure.invalid }
        let count = CGImageSourceGetCount(source)
        guard count > 0, count <= 64 else { throw Failure.capacity }
        for index in 0..<count {
            // Apply EXIF orientation before OCR and discard all source metadata.
            let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 4096]
            guard let image = CGImageSourceCreateThumbnailAtIndex(source, index, options as CFDictionary) else { throw Failure.invalid }
            pages.append(try inspect(image))
        }
    } else if mime.hasPrefix("audio/") || mime.hasPrefix("video/") {
        guard let url else { throw Failure.invalid }
        transcript = try speech(url, locale: request["locale"] as? String ?? "en-US")
        if mime.hasPrefix("video/") {
            let asset = AVURLAsset(url: url)
            let duration = CMTimeGetSeconds(asset.duration)
            guard duration.isFinite, duration > 0, duration <= 300 else { throw Failure.capacity }
            let generator = AVAssetImageGenerator(asset: asset); generator.appliesPreferredTrackTransform = true
            generator.maximumSize = CGSize(width: 1920, height: 1920)
            // Video bytes never leave this helper. OCR samples enrich the safe
            // text transcript; they are not a claim of frame-complete masking.
            for second in stride(from: 0, to: duration, by: 2) {
                let image = try generator.copyCGImage(at: CMTime(seconds: second, preferredTimescale: 600), actualTime: nil)
                let page = try inspect(image)
                transcript += "\n[Video \(Int(second))s] " + page.blocks.map(\.text).joined(separator: "\n")
            }
        }
    } else { throw Failure.invalid }
    let records = try pages.map { page -> [[String: Any]] in
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(page.blocks)) as! [[String: Any]]
    }
    try line(["version": 1, "pages": records, "transcript": transcript])
    let projection = try input()
    guard let masks = projection["masks"] as? [[Int]], masks.count == pages.count else { throw Failure.invalid }
    if pages.isEmpty { try line(["version": 1, "mimeType": "text/plain", "data": ""]); return }
    let images = try pages.enumerated().map { try masked($0.element, indices: masks[$0.offset]) }
    let data: Data; let outputMime: String
    if images.count == 1 && mime.hasPrefix("image/") {
        let bitmap = NSBitmapImageRep(cgImage: images[0])
        guard let png = bitmap.representation(using: .png, properties: [:]) else { throw Failure.invalid }
        if let limit = request["maxImageBytes"] as? Int, png.count > limit {
            data = try boundedJPEG(images[0], limit: limit); outputMime = "image/jpeg"
        } else {
            data = png; outputMime = "image/png"
        }
    } else {
        let pdf = PDFDocument()
        for (index, image) in images.enumerated() {
            guard let page = PDFPage(image: NSImage(cgImage: image, size: NSSize(width: image.width, height: image.height))) else { throw Failure.invalid }
            pdf.insert(page, at: index)
        }
        guard let output = pdf.dataRepresentation() else { throw Failure.invalid }
        data = output; outputMime = "application/pdf"
    }
    guard data.count <= 50 * 1024 * 1024 else { throw Failure.capacity }
    try line(["version": 1, "mimeType": outputMime, "data": data.base64EncodedString()])
}
do { try main() } catch {
    try? line(["errorCode": (error as? Failure)?.rawValue ?? Failure.unavailable.rawValue]); exit(1)
}
