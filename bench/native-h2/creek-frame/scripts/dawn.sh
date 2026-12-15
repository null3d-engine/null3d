# Fetches files of the pinned Dawn release into the cache that the other spikes use. Source it, then
# call `dawn_archive <name> <sha256>`, which prints the folder that holds the extracted archive.
DAWN_TAG="binaries-158.1.0"
DAWN_URL="https://github.com/wcandillon/react-native-skia/releases/download/${DAWN_TAG}"
DAWN_CACHE="${H2_DAWN_CACHE:-$HOME/Library/Caches/h2-dawn}/${DAWN_TAG}"

dawn_archive() {
  local name="$1" expected="$2" archive="$DAWN_CACHE/$1" folder="$DAWN_CACHE/creek-frame/${1%.zip}"
  mkdir -p "$DAWN_CACHE/creek-frame"
  if [[ ! -f "$archive" ]]; then
    curl --fail --location --silent --show-error --output "$archive.part" "$DAWN_URL/$name"
    mv "$archive.part" "$archive"
  fi
  if [[ "$(shasum -a 256 "$archive" | cut -d ' ' -f 1)" != "$expected" ]]; then
    echo "error: $archive does not have the SHA-256 $expected" >&2
    return 1
  fi
  if [[ ! -d "$folder" ]]; then
    mkdir "$folder.part"
    unzip -q "$archive" -d "$folder.part"
    mv "$folder.part" "$folder"
  fi
  echo "$folder"
}

dawn_headers() {
  dawn_archive dawn-headers.zip 52306f91ada60f507924ae2b377423b4630ba2610f6921771026831d1dcd7ee6
}
