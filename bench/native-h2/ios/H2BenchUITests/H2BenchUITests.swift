import XCTest

/// Drives the benchmark app on a device and returns the JSON result. The app
/// also writes the result to the system log with the H2RESULT prefix, which
/// BrowserStack captures in device logs. The attachment keeps a copy inside
/// the test report.
final class H2BenchUITests: XCTestCase {
    func testBenchmarkCompletes() throws {
        let app = XCUIApplication()
        app.launch()

        let status = app.staticTexts["benchmark.status"]
        let result = app.textViews["benchmark.result"]
        let deadline = Date().addingTimeInterval(900)
        var json = ""

        while Date() < deadline {
            if status.exists {
                if status.label == "Done" {
                    json = (result.value as? String) ?? result.label
                    break
                }
                if status.label == "Failed" {
                    XCTFail("benchmark failed: \((result.value as? String) ?? "no detail")")
                    return
                }
            }
            Thread.sleep(forTimeInterval: 0.5)
        }

        XCTAssertFalse(json.isEmpty, "benchmark did not finish within 15 minutes")

        let attachment = XCTAttachment(string: json)
        attachment.name = "H2RESULT"
        attachment.lifetime = .keepAlways
        add(attachment)

        print("H2RESULT: \(json)")
    }
}
