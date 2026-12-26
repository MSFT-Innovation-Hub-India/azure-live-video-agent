import { AppError } from "./errors.ts";

export function validateJpeg(data: Uint8Array): void {
  const invalid = () =>
    new AppError(400, "invalid_image", "Send a valid, bounded JPEG image.");
  if (
    data.length < 16 ||
    data.length > 2_000_000 ||
    data[0] !== 0xff ||
    data[1] !== 0xd8 ||
    data[data.length - 2] !== 0xff ||
    data[data.length - 1] !== 0xd9
  )
    throw invalid();
  let offset = 2;
  let dimensions = false;
  while (offset + 3 < data.length) {
    if (data[offset] !== 0xff) throw invalid();
    while (data[offset] === 0xff) offset++;
    const marker = data[offset++];
    if (marker === undefined || marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 1 >= data.length) throw invalid();
    const size = (data[offset]! << 8) | data[offset + 1]!;
    if (size < 2 || offset + size > data.length) throw invalid();
    if (marker === 0xda) {
      if (!dimensions || size < 6 || offset + size >= data.length - 2)
        throw invalid();
      return;
    }
    if (
      [
        0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce,
        0xcf,
      ].includes(marker)
    ) {
      if (size < 8) throw invalid();
      const height = (data[offset + 3]! << 8) | data[offset + 4]!;
      const width = (data[offset + 5]! << 8) | data[offset + 6]!;
      if (width < 11 || height < 11 || width > 4096 || height > 4096)
        throw invalid();
      dimensions = true;
    }
    offset += size;
  }
  throw invalid();
}
