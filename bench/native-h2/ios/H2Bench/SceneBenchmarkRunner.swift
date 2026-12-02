import Foundation
import JavaScriptCore

struct SceneBenchmarkOptions {
    /// Objects that move every frame.
    var objectCount: Int = 1000
    /// Rows in the instance batch.
    var batchRows: Int = 4096
    var warmupFrames: Int = 45
    var measuredFrames: Int = 180
    var repeats: Int = 3
    var runtimeName: String = "javascriptcore-ios"
    /// The frame shape: the moving stress, or Creek's steady frame.
    var shape: String = "move"
}

struct SceneBenchmarkResult {
    /// The bundle's result object, as JSON text.
    let json: String
}

enum SceneBenchmarkError: LocalizedError {
    case missingScript
    case unreadableScript(String)
    case contextUnavailable
    case scriptFailed(String)
    case entryMissing
    case invocationFailed(String)
    case emptyResult
    case unexpectedLabel(String)

    var errorDescription: String? {
        switch self {
        case .missingScript:
            return "scene-bench.js is not in the app bundle"
        case .unreadableScript(let detail):
            return "could not read scene-bench.js: \(detail)"
        case .contextUnavailable:
            return "could not create a JavaScriptCore context"
        case .scriptFailed(let detail):
            return "the scene benchmark script threw: \(detail)"
        case .entryMissing:
            return "the scene benchmark script did not define Null3DSceneBench.run"
        case .invocationFailed(let detail):
            return "the scene benchmark entry threw: \(detail)"
        case .emptyResult:
            return "the scene benchmark entry returned no JSON"
        case .unexpectedLabel(let label):
            return "the scene result does not carry the TypeScript-plus-stub label: \(label)"
        }
    }
}

/// Runs the scene-update benchmark on the host's JavaScriptCore context. Every figure it reports is
/// the TypeScript pipeline plus a JavaScript core stub, not a native-core figure.
final class SceneBenchmarkRunner {
    static let resultPrefix = "H2SCENE:"
    static let filePrefix = "H2SCENEFILE:"

    func run(options: SceneBenchmarkOptions = SceneBenchmarkOptions(),
             completion: @escaping (Result<SceneBenchmarkResult, SceneBenchmarkError>) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            let result = self.runSynchronously(options: options)
            DispatchQueue.main.async { completion(result) }
        }
    }

    private func runSynchronously(options: SceneBenchmarkOptions) -> Result<SceneBenchmarkResult, SceneBenchmarkError> {
        guard let url = Bundle.main.url(forResource: "scene-bench", withExtension: "js") else {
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
        HostEnvironment.inject(into: context)

        context.evaluateScript(source, withSourceURL: url)
        if let pendingException {
            return .failure(.scriptFailed(pendingException))
        }

        guard let entry = context.objectForKeyedSubscript("Null3DSceneBench"),
              entry.hasProperty("run") else {
            return .failure(.entryMissing)
        }

        pendingException = nil
        guard let invocation = context.evaluateScript(Self.invocationSource) else {
            return .failure(.entryMissing)
        }
        let value = invocation.call(withArguments: [
            options.objectCount,
            options.batchRows,
            options.warmupFrames,
            options.measuredFrames,
            options.repeats,
            options.runtimeName,
            options.shape
        ])
        if let pendingException {
            return .failure(.invocationFailed(pendingException))
        }
        guard let json = value?.toString(), json != "undefined", !json.isEmpty else {
            return .failure(.emptyResult)
        }

        guard let data = json.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let label = object["label"] as? String else {
            return .failure(.emptyResult)
        }
        guard label.hasPrefix("TypeScript") else {
            return .failure(.unexpectedLabel(label))
        }

        NSLog("%@ %@", Self.resultPrefix, json)
        Self.writeResult(json)
        return .success(SceneBenchmarkResult(json: json))
    }

    /// Calls the bundle's synchronous entry with the scene shape and the frame settings.
    private static let invocationSource = """
    (function (n, m, warmupFrames, measuredFrames, repeats, runtimeName, shape) {
        var api = globalThis.Null3DSceneBench;
        if (!api || typeof api.run !== "function") {
            throw new Error("Null3DSceneBench.run is not defined");
        }
        return api.run({
            n: n,
            m: m,
            warmup: warmupFrames,
            frames: measuredFrames,
            repeats: repeats,
            runtime: runtimeName,
            shape: shape
        });
    })
    """

    /// Writes the full scene result beside the binding result.
    private static func writeResult(_ json: String) {
        guard let directory = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            return
        }
        let url = directory.appendingPathComponent("h2-scene-result.json")
        do {
            try json.write(to: url, atomically: true, encoding: .utf8)
            NSLog("%@ %@", Self.filePrefix, url.path)
        } catch {
            NSLog("H2SCENEFILEERROR: %@", error.localizedDescription)
        }
    }
}
