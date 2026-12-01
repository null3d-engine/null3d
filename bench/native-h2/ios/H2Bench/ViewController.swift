import UIKit

/// Shows the benchmark state and the raw JSON result. The result is also
/// written to the system log with the H2RESULT prefix so a test runner can
/// read it without touching the screen.
final class ViewController: UIViewController {
    private let statusLabel = UILabel()
    private let resultView = UITextView()
    private let runButton = UIButton(type: .system)
    private let runner = BenchmarkRunner()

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

        let stack = UIStackView(arrangedSubviews: [statusLabel, runButton, resultView])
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

    @objc private func startRun() {
        runButton.isEnabled = false
        statusLabel.text = "Running"
        resultView.text = ""

        runner.run { [weak self] result in
            guard let self else { return }
            self.runButton.isEnabled = true
            switch result {
            case .success(let value):
                self.statusLabel.text = "Done"
                self.resultView.text = "\(BenchmarkRunner.resultPrefix) \(value.summaryJSON)\n\n\(value.fullJSON)"
            case .failure(let error):
                self.statusLabel.text = "Failed"
                self.resultView.text = error.localizedDescription
                NSLog("H2ERROR: %@", error.localizedDescription)
            }
        }
    }
}
