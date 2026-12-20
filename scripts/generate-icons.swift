import AppKit

for size in [16, 48, 128] {
    // Draw in declared pixels even when the Mac has a Retina display.
    let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size,
                                  bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                                  isPlanar: false, colorSpaceName: .deviceRGB,
                                  bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
    let bounds = NSRect(x: 0, y: 0, width: size, height: size)
    NSColor(calibratedRed: 0.15, green: 0.45, blue: 0.49, alpha: 1).setFill()
    NSBezierPath(roundedRect: bounds, xRadius: CGFloat(size) * 0.22, yRadius: CGFloat(size) * 0.22).fill()
    let letter = "R" as NSString
    let font = NSFont.systemFont(ofSize: CGFloat(size) * 0.67, weight: .bold)
    let attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: NSColor.white]
    let letterSize = letter.size(withAttributes: attributes)
    let letterRect = NSRect(x: (CGFloat(size) - letterSize.width) / 2,
                            y: (CGFloat(size) - letterSize.height) / 2,
                            width: letterSize.width, height: letterSize.height)
    letter.draw(in: letterRect, withAttributes: attributes)
    NSGraphicsContext.restoreGraphicsState()
    let data = bitmap.representation(using: .png, properties: [:])!
    try data.write(to: URL(fileURLWithPath: "public/icon-\(size).png"))
}
