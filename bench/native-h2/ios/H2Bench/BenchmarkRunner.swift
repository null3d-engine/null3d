import Foundation
import JavaScriptCore

struct BenchmarkResult {
    /// The benchmark's own object, as JSON. It holds both modes: js and nativeHook.
    let fullJSON: String
    /// A summary that fits one log entry and one screen.
    let summaryJSON: String
}

struct BenchmarkOptions {
    var warmupFrames: Int = 30
    var measuredFrames: Int = 300
    var repeats: Int = 3
    var runtimeName: String = "javascriptcore-ios"
}

enum BenchmarkError: LocalizedError {
    case missingScript
    case unreadableScript(String)
    case contextUnavailable
    case scriptFailed(String)
    case entryMissing
    case invocationFailed(String)
    case emptyResult

    var errorDescription: String? {
        switch self {
        case .missingScript:
            return "replay-bench.js is not in the app bundle"
        case .unreadableScript(let detail):
            return "could not read replay-bench.js: \(detail)"
        case .contextUnavailable:
            return "could not create a JavaScriptCore context"
        case .scriptFailed(let detail):
            return "the benchmark script threw: \(detail)"
        case .entryMissing:
            return "the benchmark script did not define its entry point"
        case .invocationFailed(let detail):
            return "the benchmark entry threw: \(detail)"
        case .emptyResult:
            return "the benchmark entry returned no JSON"
        }
    }
}

/// Runs both benchmark modes in one JavaScriptCore context on a background
/// thread: the replay alone, then the replay with a native call at every mock
/// GPU method. The difference is the JavaScript-to-native binding cost.
final class BenchmarkRunner {
    static let resultPrefix = "H2RESULT:"

    func run(options: BenchmarkOptions = BenchmarkOptions(),
             completion: @escaping (Result<BenchmarkResult, BenchmarkError>) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            let result = self.runSynchronously(options: options)
            DispatchQueue.main.async { completion(result) }
        }
    }

    private func runSynchronously(options: BenchmarkOptions) -> Result<BenchmarkResult, BenchmarkError> {
        Self.verifySummaryFits()

        guard let url = Bundle.main.url(forResource: "replay-bench", withExtension: "js") else {
            return .failure(.missingScript)
        }
        let source: String
        do {
            source = try String(contentsOf: url, encoding: .utf8)
        } catch {
            return .failure(.unreadableScript(error.localizedDescription))
        }
        guard let context = JSContext() else {
            return .failure(.contextUnavailable)
        }

        var pendingException: String?
        context.exceptionHandler = { _, exception in
            pendingException = exception?.toString() ?? "unknown JavaScript exception"
        }
        injectHostObjects(into: context)

        context.evaluateScript(source, withSourceURL: url)
        if let pendingException {
            return .failure(.scriptFailed(pendingException))
        }

        guard let entry = context.objectForKeyedSubscript(Self.entryPointName),
              entry.hasProperty("runModesJSON") else {
            return .failure(.entryMissing)
        }

        pendingException = nil
        let invocation = context.evaluateScript(Self.invocationSource)
        guard let invocation else {
            return .failure(.entryMissing)
        }
        let value = invocation.call(withArguments: [
            options.warmupFrames,
            options.measuredFrames,
            options.repeats,
            options.runtimeName
        ])
        if let pendingException {
            return .failure(.invocationFailed(pendingException))
        }
        guard let json = value?.toString(), json != "undefined", !json.isEmpty else {
            return .failure(.emptyResult)
        }

        guard let summary = Self.compactModes(from: json) else {
            return .failure(.emptyResult)
        }
        NSLog("%@ %@", Self.resultPrefix, summary)
        return .success(BenchmarkResult(fullJSON: json, summaryJSON: summary))
    }

    /// The cap for one log entry and one screen read. The summary uses only a
    /// fixed short field list, so wide values cannot push it past this.
    private static let summaryCap = 900

    /// Keeps only the fields that every result must carry, for both modes.
    /// `nativeCallSink` is part of the fixed list; nothing is dropped for size.
    private static func compactModes(from json: String) -> String? {
        guard let data = json.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let js = object["js"] as? [String: Any],
              let nativeHook = object["nativeHook"] as? [String: Any] else {
            return nil
        }

        let required = [
            "runtime", "medianMs", "p95Ms", "frames",
            "commandCount", "drawCallsPerFrame", "skippedDrawsPerFrame",
            "nativeCallsPerFrame", "nativeCallSink"
        ]
        func summary(_ mode: String, _ result: [String: Any]) -> [String: Any]? {
            var compact: [String: Any] = ["mode": mode]
            for key in required {
                guard let value = result[key] else { return nil }
                compact[key] = value
            }
            return compact
        }

        guard let jsSummary = summary("js", js),
              let nativeSummary = summary("nativeHook", nativeHook) else {
            return nil
        }
        let combined: [String: Any] = [
            "js": jsSummary,
            "nativeHook": nativeSummary
        ]
        return (try? JSONSerialization.data(withJSONObject: combined))
            .flatMap { String(data: $0, encoding: .utf8) }
    }

    /// Checks the widest possible summary, with a 19-digit sink and long
    /// numbers, against the cap. A failure stops the run instead of sending a
    /// line that the log could cut.
    private static func verifySummaryFits() {
        let widestDouble = 1.2345678901234567
        let widestSink = Int64.max
        func wide(_ mode: String) -> [String: Any] {
            [
                "mode": mode,
                "runtime": String(repeating: "x", count: 64),
                "medianMs": widestDouble,
                "p95Ms": widestDouble,
                "frames": 999_999,
                "commandCount": 999_999,
                "drawCallsPerFrame": 999_999,
                "skippedDrawsPerFrame": 999_999,
                "nativeCallsPerFrame": 999_999,
                "nativeCallSink": widestSink
            ]
        }
        let widest: [String: Any] = ["js": wide("js"), "nativeHook": wide("nativeHook")]
        let count = (try? JSONSerialization.data(withJSONObject: widest))?.count ?? .max
        NSLog("H2SUMMARYCHECK: %d bytes, cap %d", count, summaryCap)
        precondition(count <= summaryCap, "benchmark summary exceeds its cap")
    }

    // MARK: - Script configuration

    private static let entryPointName = "Null3DReplayBench"

    /// Runs both modes from one call. The bundle runs the JS-only pass with the
    /// hook disabled and the native pass with it enabled.
    private static let invocationSource = """
    (function (warmupFrames, measuredFrames, repeats, runtimeName) {
        var api = globalThis.Null3DReplayBench;
        if (!api) {
            throw new Error("Null3DReplayBench is not defined");
        }
        if (typeof api.runModesJSON !== "function") {
            throw new Error("Null3DReplayBench has no runModesJSON function");
        }
        return api.runModesJSON({
            warmup: warmupFrames,
            frames: measuredFrames,
            repeats: repeats,
            runtime: runtimeName
        });
    })
    """

    private final class NativeCallCounter {
        private(set) var value = 0

        func next() -> Int32 {
            value &+= 1
            return Int32(truncatingIfNeeded: value)
        }
    }

    private func injectHostObjects(into context: JSContext) {
        let log: @convention(block) (String) -> Void = { message in
            NSLog("H2JSLOG: %@", message)
        }
        context.setObject(log, forKeyedSubscript: "__h2Log" as NSString)

        let now: @convention(block) () -> Double = {
            Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000.0
        }
        context.setObject(now, forKeyedSubscript: "__h2Now" as NSString)

        // The benchmark calls this once for every mock GPU method in the
        // native pass and adds the return value to its sink. It does no GPU
        // work; it only pays the JavaScript-to-native hop.
        let counter = NativeCallCounter()
        let nativeCall: @convention(block) (Int32, Int32, Int32, Int32) -> Int32 = { a, b, c, d in
            let next = counter.next()
            return a &+ b &+ c &+ d &+ next
        }
        context.setObject(nativeCall, forKeyedSubscript: "__h2NativeCall" as NSString)

        context.evaluateScript(Self.hostPrelude)
        if let exception = context.exception {
            NSLog("H2HOSTEXCEPTION: %@", exception.toString() ?? "unknown")
        }
    }

    /// JavaScriptCore has no browser globals. The benchmark uses a monotonic
    /// clock and a console, so both are provided here. `performance.now` reads
    /// the host clock in milliseconds with sub-microsecond resolution.
    private static let hostPrelude = """
    (function () {
        var join = function (args) {
            var parts = [];
            for (var i = 0; i < args.length; i++) {
                parts.push(String(args[i]));
            }
            return parts.join(" ");
        };
        globalThis.console = {
            log: function () { __h2Log(join(arguments)); },
            info: function () { __h2Log(join(arguments)); },
            warn: function () { __h2Log("WARN " + join(arguments)); },
            error: function () { __h2Log("ERROR " + join(arguments)); }
        };
        globalThis.print = console.log;

        if (typeof globalThis.performance === "undefined") {
            globalThis.performance = {};
        }
        globalThis.performance.now = function () { return __h2Now(); };
        globalThis.performance.timeOrigin = 0;

        if (typeof globalThis.global === "undefined") {
            globalThis.global = globalThis;
        }
        if (typeof globalThis.setTimeout === "undefined") {
            globalThis.setTimeout = function (fn) { fn(); return 0; };
            globalThis.clearTimeout = function () {};
        }
    })();
    """
}
