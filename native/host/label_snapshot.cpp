#include "label_snapshot.h"

#include <cmath>
#include <cstring>
#include <unordered_set>

namespace null3d::host {

namespace {

void SetError(std::string* error, const std::string& message) {
	if (error != nullptr) *error = message;
}

uint16_t ReadU16(const uint8_t* bytes) {
	return static_cast<uint16_t>(bytes[0]) | (static_cast<uint16_t>(bytes[1]) << 8);
}

uint32_t ReadU32(const uint8_t* bytes) {
	return static_cast<uint32_t>(bytes[0]) |
		(static_cast<uint32_t>(bytes[1]) << 8) |
		(static_cast<uint32_t>(bytes[2]) << 16) |
		(static_cast<uint32_t>(bytes[3]) << 24);
}

float ReadF32(const uint8_t* bytes) {
	const uint32_t bits = ReadU32(bytes);
	float value = 0.0f;
	std::memcpy(&value, &bits, sizeof value);
	return value;
}

bool AllZero(const uint8_t* bytes, size_t start, size_t end) {
	for (size_t at = start; at < end; ++at) {
		if (bytes[at] != 0) return false;
	}
	return true;
}

} // namespace

bool ValidateLabelSnapshotHeader(
	const uint8_t* data, size_t length, LabelSnapshotHeader* header, std::string* error) {
	if (data == nullptr)
		return (SetError(error, "the label snapshot has no bytes"), false);
	if (length < kLabelSnapshotHeaderBytes)
		return (SetError(error, "a label snapshot needs a 32-byte header."), false);
	if (data[0] != 'N' || data[1] != '3' || data[2] != 'L' || data[3] != 'B')
		return (SetError(error, "the label snapshot magic is not N3LB."), false);
	const uint16_t version = ReadU16(data + 4);
	if (version != kLabelSnapshotVersion)
		return (SetError(error, "unsupported label snapshot version " + std::to_string(version) + "."),
			false);
	const uint16_t flags = ReadU16(data + 6);
	if (flags != 0) return (SetError(error, "label snapshot header flags must be zero."), false);
	const uint32_t view_token = ReadU32(data + 8);
	const uint32_t binding_epoch = ReadU32(data + 12);
	const uint32_t presented_frame = ReadU32(data + 16);
	const uint32_t record_count = ReadU32(data + 20);
	const uint32_t record_bytes = ReadU32(data + 24);
	const uint32_t reserved = ReadU32(data + 28);
	if (record_bytes != kLabelSnapshotRecordBytes)
		return (SetError(error, "label snapshot records must be 64 bytes."), false);
	if (reserved != 0)
		return (SetError(error, "label snapshot header reserved field must be zero."), false);
	if (record_count > kMaxLabelBindings)
		return (SetError(error, "label snapshot has more than 1024 records."), false);
	if (length != kLabelSnapshotHeaderBytes + static_cast<size_t>(record_count) * kLabelSnapshotRecordBytes)
		return (SetError(error, "label snapshot byte length does not match its record count."), false);
	if (header != nullptr) {
		header->view_token = view_token;
		header->binding_epoch = binding_epoch;
		header->presented_frame = presented_frame;
		header->record_count = record_count;
	}
	return true;
}

bool ParseLabelSnapshot(
	const uint8_t* data, size_t length, LabelSnapshot* snapshot, std::string* error) {
	LabelSnapshotHeader header;
	if (!ValidateLabelSnapshotHeader(data, length, &header, error)) return false;
	std::vector<LabelSnapshotRecord> records;
	records.reserve(header.record_count);
	std::unordered_set<uint32_t> handles;
	for (uint32_t index = 0; index < header.record_count; ++index) {
		const uint8_t* base = data + kLabelSnapshotHeaderBytes +
			static_cast<size_t>(index) * kLabelSnapshotRecordBytes;
		LabelSnapshotRecord record;
		record.handle = ReadU32(base);
		if (record.handle == 0) {
			return (SetError(error, "label record " + std::to_string(index) + " has handle 0."), false);
		}
		if (!handles.insert(record.handle).second) {
			return (SetError(
				error, "label record " + std::to_string(index) + " repeats handle " +
					std::to_string(record.handle) + "."),
				false);
		}
		record.kind = base[4];
		record.flags = base[5];
		if (ReadU16(base + 6) != 0) {
			return (SetError(
				error, "label record " + std::to_string(index) + " reserved field must be zero."),
				false);
		}
		if (record.kind != kLabelKindHidden && record.kind != kLabelKindScreen &&
			record.kind != kLabelKind3d) {
			return (SetError(
				error, "label record " + std::to_string(index) + " has unknown kind " +
					std::to_string(record.kind) + "."),
				false);
		}
		if ((record.flags & ~0x03u) != 0) {
			return (SetError(
				error, "label record " + std::to_string(index) + " has invalid flags " +
					std::to_string(record.flags) + "."),
				false);
		}
		if (record.kind == kLabelKindHidden) {
			if (record.flags != 0) {
				return (SetError(
					error, "hidden label record " + std::to_string(index) + " must have zero flags."),
					false);
			}
			if (!AllZero(base, 8, kLabelSnapshotRecordBytes)) {
				return (SetError(
					error, "hidden label record " + std::to_string(index) + " must have zero payload."),
					false);
			}
		} else if (record.kind == kLabelKindScreen) {
			if ((record.flags & kLabelFlagMatrixValid) != 0) {
				return (SetError(
					error, "screen label record " + std::to_string(index) +
						" must not set matrix valid."),
					false);
			}
			record.x = ReadF32(base + 8);
			record.y = ReadF32(base + 12);
			if (!std::isfinite(record.x) || !std::isfinite(record.y)) {
				return (SetError(
					error, "screen label record " + std::to_string(index) +
						" has a non-finite position."),
					false);
			}
			if (!AllZero(base, 16, kLabelSnapshotRecordBytes)) {
				return (SetError(
					error, "screen label record " + std::to_string(index) + " has non-zero padding."),
					false);
			}
		} else {
			if ((record.flags & kLabelFlagMatrixValid) == 0) {
				return (SetError(
					error, "3D label record " + std::to_string(index) +
						" must set matrix valid."),
					false);
			}
			for (size_t k = 0; k < 9; ++k) {
				record.matrix[k] = ReadF32(base + 8 + k * 4);
				if (!std::isfinite(record.matrix[k])) {
					return (SetError(
						error, "3D label record " + std::to_string(index) +
							" has a non-finite matrix."),
						false);
				}
			}
			if (!AllZero(base, 44, kLabelSnapshotRecordBytes)) {
				return (SetError(
					error, "3D label record " + std::to_string(index) + " has non-zero padding."),
					false);
			}
		}
		records.push_back(record);
	}
	if (snapshot != nullptr) {
		snapshot->header = header;
		snapshot->records = std::move(records);
	}
	return true;
}

} // namespace null3d::host
