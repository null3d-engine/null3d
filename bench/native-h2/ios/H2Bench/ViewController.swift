import UIKit

/// Shows the benchmark state and the raw JSON result. The result is also written to the system
/// log with the H2RESULT or H2SCENE prefix so a test runner can read it without touching the
/// screen.
final class ViewController: UIViewController {
    private enum Mode {
        case binding
        case scene
    }

    private let statusLabel = UILabel()
    private let modeControl = UISegmentedControl(items: ["Binding v2", "Scene"])
    private let modeCaption = UILabel()
    private let resultView = UITextView()
    private let runButton = UIButton(type: .system)
    private let runner = BenchmarkRunner()
    private let sceneRunner = SceneBenchmarkRunner()

    private var mode: Mode {
        modeControl.selectedSegmentIndex == 1 ? .scene : .binding
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        configureViews()
        UIApplication.shared.isIdleTimerDisabled = true
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if resultView.text.isEmpty {
            startRun()
        }
    }

    private func configureViews() {
        statusLabel.text = "Waiting"
        statusLabel.font = .preferredFont(forTextStyle: .headline)
        statusLabel.textAlignment = .center
        statusLabel.accessibilityIdentifier = "benchmark.status"

        let sceneLabel = "TypeScript pipeline plus a JavaScript core stub; this is not a Rust-core figure."
        let arguments = ProcessInfo.processInfo.arguments
        modeControl.selectedSegmentIndex =
            arguments.contains("--scene") || arguments.contains("--scene-creek") ? 1 : 0
        modeControl.addTarget(self, action: #selector(modeChanged), for: .valueChanged)
        modeControl.accessibilityIdentifier = "benchmark.mode"

        modeCaption.font = .preferredFont(forTextStyle: .caption1)
        modeCaption.textColor = .secondaryLabel
        modeCaption.numberOfLines = 0
        modeCaption.textAlignment = .center
        modeCaption.text = mode == .scene ? sceneLabel : "Replay plus native binding hooks."

        resultView.isEditable = false
        resultView.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        resultView.textColor = .label
        resultView.backgroundColor = .secondarySystemBackground
        resultView.layer.cornerRadius = 8
        resultView.textContainerInset = UIEdgeInsets(top: 8, left: 8, bottom: 8, right: 8)
        resultView.accessibilityIdentifier = "benchmark.result"

        runButton.setTitle("Run again", for: .normal)
        runButton.addTarget(self, action: #selector(startRun), for: .touchUpInside)
        runButton.accessibilityIdentifier = "benchmark.run"

        let stack = UIStackView(arrangedSubviews: [
            statusLabel, modeControl, modeCaption, runButton, resultView
        ])
        stack.axis = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 16),
            stack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 12),
            stack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -12),
            stack.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -12),
            resultView.heightAnchor.constraint(greaterThanOrEqualToConstant: 240)
        ])
    }

    @objc private func modeChanged() {
        statusLabel.text = "Ready"
        resultView.text = ""
        modeCaption.text = mode == .scene
            ? "TypeScript pipeline plus a JavaScript core stub; this is not a Rust-core figure."
            : "Replay plus native binding hooks."
    }

    @objc private func startRun() {
        runButton.isEnabled = false
        modeControl.isEnabled = false
        statusLabel.text = "Running"
        resultView.text = ""

        switch mode {
        case .binding:
            runner.run { [weak self] result in
                self?.finish(result: result.mapError { $0 as Error }, prefix: BenchmarkRunner.resultPrefix)
            }
        case .scene:
            var options = SceneBenchmarkOptions()
            options.shape = ProcessInfo.processInfo.arguments.contains("--scene-creek") ? "creek" : "move"
            sceneRunner.run(options: options) { [weak self] result in
                self?.finish(result: result.mapError { $0 as Error }, prefix: SceneBenchmarkRunner.resultPrefix)
            }
        }
    }

    private func finish<T>(result: Result<T, Error>, prefix: String) {
        runButton.isEnabled = true
        modeControl.isEnabled = true
        switch result {
        case .success(let value):
            statusLabel.text = "Done"
            let text: String
            if let binding = value as? BenchmarkResult {
                text = "\(prefix) \(binding.summaryJSON)\n\n\(binding.fullJSON)"
            } else if let scene = value as? SceneBenchmarkResult {
                text = "\(prefix) \(scene.json)"
            } else {
                text = "\(value)"
            }
            resultView.text = text
        case .failure(let error):
            statusLabel.text = "Failed"
            resultView.text = error.localizedDescription
            NSLog("H2ERROR: %@", error.localizedDescription)
        }
    }
}
