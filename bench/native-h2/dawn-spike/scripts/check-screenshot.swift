import Foundation
import ImageIO
import CoreGraphics

guard CommandLine.arguments.count > 1 else {
    print("usage: check-screenshot.swift <png>")
    exit(2)
}

let path = CommandLine.arguments[1]
guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
      let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
    print("screenshot: unreadable")
    exit(2)
}

let width = image.width
let height = image.height
var pixels = [UInt8](repeating: 0, count: width * height * 4)
let colorSpace = CGColorSpaceCreateDeviceRGB()
guard let context = CGContext(data: &pixels,
                              width: width,
                              height: height,
                              bitsPerComponent: 8,
                              bytesPerRow: width * 4,
                              space: colorSpace,
                              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
    print("screenshot: no bitmap context")
    exit(2)
}

context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))

var orange = 0
var cyan = 0
var nonBackground = 0
for index in stride(from: 0, to: pixels.count, by: 4) {
    let r = Int(pixels[index])
    let g = Int(pixels[index + 1])
    let b = Int(pixels[index + 2])
    if r >= 200 && g >= 90 && b <= 90 { orange += 1 }
    if b >= 200 && g >= 140 && r <= 90 { cyan += 1 }
    if r + g + b > 120 { nonBackground += 1 }
}

print("screenshot width=\(width) height=\(height) orange=\(orange) cyan=\(cyan) nonBackground=\(nonBackground)")
exit(orange > 1000 && cyan > 1000 ? 0 : 1)
