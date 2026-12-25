"""log-gaps.py <record.json> [--look]
Refuses an app run of the last pair whose saved log has a hole: between two of the app's own lines inside the window lies more than
1 s beyond the app's longest frame. An app that stalls logs nothing while it stalls, so such a run is slow and still counts.
The run's frame time and the ratio play no part. A refused run takes its pair out of the record's pairs, with the reason.
--look changes nothing and prints the largest gap of each app run."""
import datetime, json, os, re, sys
LIMIT = 1.0
SUMMARY = ('runsCompleted', 'frameTimesMs', 'ratios', 'medianRatio', 'meanRatio', 'standardDeviation', 'standardDeviationPercentOfMean',
    'sampleStandardDeviation', 'sampleStandardDeviationPercentOfMean', 'standardErrorOfMedian', 'standardDeviationDefinition',
    'sampleStandardDeviationDefinition', 'standardErrorDefinition', 'verdict', 'passesRatioRule', 'ratioRule')
APP = re.compile(r'\b(?:null3d|Null3DCreek)\s*(?:\(\s*\d+\))?:')
STAMP = re.compile(r'^(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)\.(\d{3})')
def stamp(line):
    m = STAMP.match(line)
    if not m: return None
    month, day, h, mi, s, ms = map(int, m.groups())
    return datetime.datetime(2024, month, day, h, mi, s, ms * 1000)
def largest(path):
    """The largest gap inside the window in seconds. The window ends at the app's result line and starts its own length before it."""
    end = seconds = frame = None; times = []
    with open(path, errors='replace') as f:
        for line in f:
            if not APP.search(line): continue
            at = stamp(line)
            if at is None: continue
            times.append(at)
            if 'NULL3D_CREEK_STEADY {' in line and end is None:
                end = at; seconds = float(re.search(r'"secondsExact":([0-9.]+)', line).group(1))
                frame = float(re.search(r'"intervalMs":\{[^}]*"max":([0-9.]+)', line).group(1)) / 1000
    if end is None: raise SystemExit(f'{path} holds no result line')
    start = end - datetime.timedelta(seconds=seconds)
    before = [t for t in times if t <= start]
    if not before: raise SystemExit(f'{path} holds no line of the app before the window')
    inside = [max(before)] + sorted(t for t in times if start < t <= end)
    gaps = [((b - a).total_seconds(), a) for a, b in zip(inside, inside[1:])]
    size, at = max(gaps)
    return size, frame, at.strftime('%H:%M:%S.%f')[:-3], len(inside) - 1
def main():
    path = sys.argv[1]
    if not os.path.exists(path): return
    record = json.load(open(path)); refused = []
    for pair in record['pairs']:
        size, frame, at, count = largest(pair['native']['log'])
        if '--look' in sys.argv: print(f"pair {pair['pair']}: largest gap {size:.3f} s at {at}, longest frame {frame:.3f} s, {count} lines in the window")
        if size - frame > LIMIT: refused.append((pair, f"the app's log has a gap of {size:.3f} s at {at} inside the window, the longest frame took {frame:.3f} s, and at most {LIMIT:g} s more may pass"))
    if not refused or '--look' in sys.argv: return
    if len(refused) > 1 or refused[0][0] is not record['pairs'][-1]: raise SystemExit('a pair before the last one has a hole in its log; a person must look')
    pair, reason = refused[0]; native = pair['native']
    record['pairs'].pop()
    record.setdefault('failedAttempts', []).append({'pair': pair['pair'], 'run': native['run'], 'slot': native.get('slot'), 'kind': 'native', 'attempt': native['attempt'], 'session': native['sessionId'], 'stage': 'log check', 'error': reason})
    record.setdefault('setAsideRuns', []).append({'pair': pair['pair'], 'reason': reason, 'native': native, 'web': pair['web']})
    for detail in record['sessionDetails']:
        if detail.get('id') == native['sessionId']: detail['acceptedRuns'] = 0; detail['error'] = reason
    record['status'] = 'paused'; record['pairsCompleted'] = len(record['pairs'])
    # The figures over all pairs still hold the refused one. The pair program works them out again from the pairs that stay.
    for key in SUMMARY: record.pop(key, None)
    with open(path + '.part', 'w') as f: json.dump(record, f, indent='\t', ensure_ascii=False); f.write('\n')
    os.replace(path + '.part', path)
    print(f"pair {pair['pair']} refused: {reason}")
main()
