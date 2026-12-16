import AppKit

// Only the brand is part of the background. Finder localizes the instruction.
let wordmark = NSImage(contentsOfFile: CommandLine.arguments[1])!
let output = URL(fileURLWithPath: CommandLine.arguments[2])
for scale in [1, 2] {
    let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 640 * scale, pixelsHigh: 400 * scale,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
        bytesPerRow: 0, bitsPerPixel: 0)!
    bitmap.size = NSSize(width: 640, height: 400)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)!
    let gradient = NSGradient(starting: .white, ending: NSColor(white: 0.90, alpha: 1))!
    gradient.draw(in: NSRect(x: 0, y: 0, width: 640, height: 400), angle: 90)
    wordmark.draw(in: NSRect(x: 235.4, y: 289, width: 169.2, height: 24))
    NSGraphicsContext.restoreGraphicsState()
    let file = scale == 1 ? "background.png" : "background@2x.png"
    try bitmap.representation(using: .png, properties: [:])!.write(to: output.appendingPathComponent(file))
}

// Finder can localize a folder's caption independently of the app. Keep the
// logo visible beneath it. Opening this folder provides a shortcut to the
// same signed installer as the icon below.
let guide = URL(fileURLWithPath: CommandLine.arguments[3])
let labels = guide.appendingPathComponent(".localized")
try FileManager.default.createDirectory(at: labels, withIntermediateDirectories: true)
let clear = NSImage(size: NSSize(width: 256, height: 256), flipped: false) { rect in
    NSColor.clear.setFill()
    rect.fill(using: .copy)
    return true
}
guard NSWorkspace.shared.setIcon(clear, forFile: guide.path, options: []) else {
    fatalError("Cannot set the DMG guide icon")
}

// Match non-Chinese preferences explicitly. Otherwise Finder may pick a
// secondary Chinese preference on e.g. a Japanese Mac.
let languages = Locale.availableIdentifiers.compactMap { Locale.Language(identifier: $0).languageCode?.identifier }
let fallbacks = Set(languages).subtracting(["zh", "en"]).sorted()
let key = guide.deletingPathExtension().lastPathComponent
func writeLabel(_ text: String, for locales: [String]) throws {
    let data = try PropertyListSerialization.data(fromPropertyList: [key: text], format: .binary, options: 0)
    for locale in locales {
        try data.write(to: labels.appendingPathComponent(locale + ".strings"))
    }
}
try writeLabel(key, for: ["en"] + fallbacks)
try writeLabel("双击下方图标安装或更新", for: ["zh-Hans"])
try writeLabel("按兩下圖示安裝或更新", for: ["zh-Hant"])
print(String(decoding: try JSONEncoder().encode(fallbacks), as: UTF8.self))
