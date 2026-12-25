#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace null3d::host {

// The little-endian full-state label snapshot shared with the TypeScript writer and the Android
// parser. The header is 32 bytes and every record is 64 bytes.
inline constexpr size_t kLabelSnapshotHeaderBytes = 32;
inline constexpr size_t kLabelSnapshotRecordBytes = 64;
inline constexpr uint32_t kMaxLabelBindings = 1024;
inline constexpr uint16_t kLabelSnapshotVersion = 1;
inline constexpr uint8_t kLabelKindHidden = 0;
inline constexpr uint8_t kLabelKindScreen = 1;
inline constexpr uint8_t kLabelKind3d = 2;
inline constexpr uint8_t kLabelFlagShown = 0x01;
inline constexpr uint8_t kLabelFlagMatrixValid = 0x02;

struct LabelSnapshotHeader {
	uint32_t view_token = 0;
	uint32_t binding_epoch = 0;
	uint32_t presented_frame = 0;
	uint32_t record_count = 0;
};

struct LabelSnapshotRecord {
	uint32_t handle = 0;
	uint8_t kind = kLabelKindHidden;
	uint8_t flags = 0;
	float x = 0.0f;
	float y = 0.0f;
	float matrix[9] = {};
};

struct LabelSnapshot {
	LabelSnapshotHeader header;
	std::vector<LabelSnapshotRecord> records;
};

// Validates the 32-byte header and the whole-snapshot bounds. The host uses this before passing
// bytes to the platform; the Android UI parser validates every record as well.
bool ValidateLabelSnapshotHeader(
	const uint8_t* data, size_t length, LabelSnapshotHeader* header, std::string* error);

// Validates and decodes the complete snapshot, including every record field and padding byte.
bool ParseLabelSnapshot(
	const uint8_t* data, size_t length, LabelSnapshot* snapshot, std::string* error);

} // namespace null3d::host
