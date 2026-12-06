'use strict';

/**
 * Minimal read-only access to BambuLab 3MF files (ZIP archives) on disk.
 *
 * Only what the print preview needs is read: the plate picture and the model
 * metadata (title, designer, MakerWorld markers). Large mesh data is never
 * loaded into memory.
 */

const fs = require('node:fs');
const zlib = require('node:zlib');

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const MAX_PICTURE_BYTES = 8 * 1024 * 1024;
const MAX_MODEL_PREFIX_COMPRESSED = 256 * 1024;
const MAX_MODEL_FULL_BYTES = 4 * 1024 * 1024;

/**
 * @param {fs.promises.FileHandle} handle Open file.
 * @param {number} position Byte offset.
 * @param {number} length Byte count.
 * @returns {Promise<Buffer>} Read bytes.
 */
async function readAt(handle, position, length) {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    return buffer.subarray(0, bytesRead);
}

/**
 * Read the central directory of a ZIP file (ZIP64 aware).
 *
 * @param {fs.promises.FileHandle} handle Open file.
 * @returns {Promise<Map<string, {method: number, compressedSize: number, size: number, offset: number}>>} Entries by name.
 */
async function readEntries(handle) {
    const { size: fileSize } = await handle.stat();
    const tailLength = Math.min(fileSize, 65557);
    const tail = await readAt(handle, fileSize - tailLength, tailLength);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
        if (tail.readUInt32LE(i) === EOCD_SIGNATURE) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0) {
        throw new Error('not a ZIP/3MF file');
    }
    let count = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);
    if (cdOffset === 0xffffffff || cdSize === 0xffffffff || count === 0xffff) {
        const locator = eocd - 20;
        if (locator < 0 || tail.readUInt32LE(locator) !== ZIP64_LOCATOR_SIGNATURE) {
            throw new Error('ZIP64 locator missing');
        }
        const zip64Offset = Number(tail.readBigUInt64LE(locator + 8));
        const zip64 = await readAt(handle, zip64Offset, 56);
        if (zip64.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) {
            throw new Error('ZIP64 end record missing');
        }
        count = Number(zip64.readBigUInt64LE(32));
        cdSize = Number(zip64.readBigUInt64LE(40));
        cdOffset = Number(zip64.readBigUInt64LE(48));
    }
    const cd = await readAt(handle, cdOffset, cdSize);
    const entries = new Map();
    let pos = 0;
    for (let n = 0; n < count && pos + 46 <= cd.length; n++) {
        if (cd.readUInt32LE(pos) !== CENTRAL_SIGNATURE) {
            break;
        }
        const method = cd.readUInt16LE(pos + 10);
        let compressedSize = cd.readUInt32LE(pos + 20);
        let size = cd.readUInt32LE(pos + 24);
        const nameLength = cd.readUInt16LE(pos + 28);
        const extraLength = cd.readUInt16LE(pos + 30);
        const commentLength = cd.readUInt16LE(pos + 32);
        let offset = cd.readUInt32LE(pos + 42);
        const name = cd.toString('utf8', pos + 46, pos + 46 + nameLength);
        // ZIP64 extra field: only the fields that are 0xFFFFFFFF are present, in this order.
        let extra = pos + 46 + nameLength;
        const extraEnd = extra + extraLength;
        while (extra + 4 <= extraEnd) {
            const id = cd.readUInt16LE(extra);
            const length = cd.readUInt16LE(extra + 2);
            if (id === 0x0001) {
                let p = extra + 4;
                if (size === 0xffffffff) {
                    size = Number(cd.readBigUInt64LE(p));
                    p += 8;
                }
                if (compressedSize === 0xffffffff) {
                    compressedSize = Number(cd.readBigUInt64LE(p));
                    p += 8;
                }
                if (offset === 0xffffffff) {
                    offset = Number(cd.readBigUInt64LE(p));
                }
            }
            extra += 4 + length;
        }
        entries.set(name, { method, compressedSize, size, offset });
        pos += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
}

/**
 * @param {fs.promises.FileHandle} handle Open file.
 * @param {{offset: number}} entry Entry.
 * @returns {Promise<number>} Offset of the compressed data.
 */
async function dataOffset(handle, entry) {
    const header = await readAt(handle, entry.offset, 30);
    if (header.length < 30 || header.readUInt32LE(0) !== LOCAL_SIGNATURE) {
        throw new Error('invalid local header');
    }
    return entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
}

/**
 * Read a complete (small) entry.
 *
 * @param {fs.promises.FileHandle} handle Open file.
 * @param {{method: number, compressedSize: number, size: number, offset: number}} entry Entry.
 * @param {number} [maxBytes] Size limit.
 * @returns {Promise<Buffer>} Uncompressed content.
 */
async function readEntry(handle, entry, maxBytes = MAX_PICTURE_BYTES) {
    if (entry.size > maxBytes || entry.compressedSize > maxBytes) {
        throw new Error('entry too large');
    }
    const data = await readAt(handle, await dataOffset(handle, entry), entry.compressedSize);
    if (entry.method === 0) {
        return data;
    }
    if (entry.method === 8) {
        return zlib.inflateRawSync(data, { maxOutputLength: maxBytes });
    }
    throw new Error(`unsupported compression ${entry.method}`);
}

/**
 * Read the beginning of a large entry as text.
 *
 * @param {fs.promises.FileHandle} handle Open file.
 * @param {{method: number, compressedSize: number, offset: number}} entry Entry.
 * @returns {Promise<string>} Text prefix.
 */
async function readTextPrefix(handle, entry) {
    const length = Math.min(entry.compressedSize, MAX_MODEL_PREFIX_COMPRESSED);
    const data = await readAt(handle, await dataOffset(handle, entry), length);
    let text;
    if (entry.method === 0) {
        text = data.toString('utf8');
    } else if (entry.method === 8) {
        text = zlib.inflateRawSync(data, { finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString('utf8');
    } else {
        return '';
    }
    return text;
}

/**
 * @param {string} value XML text.
 * @returns {string} Decoded text.
 */
function decodeXml(value) {
    return value
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
        .replace(/&amp;/g, '&');
}

/**
 * Extract the model metadata from 3D/3dmodel.model.
 *
 * @param {string} xml Model XML prefix.
 * @returns {{title: string|null, designer: string|null, makerWorld: boolean, profileTitle: string|null, designModelId: string|null}} Metadata.
 */
function parseModelMetadata(xml) {
    /** @type {Record<string, string>} */
    const values = {};
    for (const match of xml.matchAll(/<metadata\s+name="([^"]+)"\s*>([^<]*)<\/metadata>/g)) {
        values[match[1]] = decodeXml(match[2]).trim();
    }
    const title = values.Title || null;
    const designer = values.Designer || values.ProfileUserName || null;
    // MakerWorld downloads carry design markers. ProfileUserId (and an empty DesignerUserId) is also
    // written for own models sliced while logged in to Bambu Studio, so it does not count
    // (own model "Kopf" on the X1C was shown as MakerWorld model, 06.12.2026).
    const makerWorld = Boolean(values.DesignModelId || values.DesignProfileId || (designer && values.DesignerUserId));
    // Used to recognise the job file when its name does not match the job (H2C, MakerWorld prints).
    const profileTitle = values.ProfileTitle || null;
    const designModelId = values.DesignModelId || null;
    return { title, designer, makerWorld, profileTitle, designModelId };
}

/**
 * Plate numbers in the order they should be tried for the preview picture.
 *
 * @param {string} sliceInfo Content of Metadata/slice_info.config (may be empty).
 * @param {string|null} gcodeFile gcode_file reported by the printer.
 * @returns {number[]} Plate numbers.
 */
function plateCandidates(sliceInfo, gcodeFile) {
    const plates = [];
    const fromFile = /plate_(\d+)\.gcode/i.exec(gcodeFile || '');
    if (fromFile) {
        plates.push(Number(fromFile[1]));
    }
    for (const match of sliceInfo.matchAll(/<metadata\s+key="index"\s+value="(\d+)"/g)) {
        plates.push(Number(match[1]));
    }
    plates.push(1);
    return [...new Set(plates)];
}

/**
 * Read preview picture and metadata from a 3MF file.
 *
 * @param {string} filePath Path of the downloaded 3MF.
 * @param {string|null} gcodeFile gcode_file reported by the printer (for the plate number).
 * @returns {Promise<{picture: Buffer|null, title: string|null, designer: string|null, makerWorld: boolean, profileTitle: string|null, designModelId: string|null}>} Result.
 */
async function readPreview(filePath, gcodeFile) {
    const handle = await fs.promises.open(filePath, 'r');
    try {
        const entries = await readEntries(handle);
        const modelEntry = entries.get('3D/3dmodel.model');
        // Sliced BambuLab files keep the meshes in 3D/Objects/, so the model file is small and
        // read completely (MakerWorld markers sit at its end). Otherwise only its head is read.
        const metadata = modelEntry
            ? parseModelMetadata(
                  modelEntry.size <= MAX_MODEL_FULL_BYTES
                      ? (await readEntry(handle, modelEntry, MAX_MODEL_FULL_BYTES)).toString('utf8')
                      : await readTextPrefix(handle, modelEntry),
              )
            : { title: null, designer: null, makerWorld: false, profileTitle: null, designModelId: null };
        const sliceEntry = entries.get('Metadata/slice_info.config');
        const sliceInfo = sliceEntry ? (await readEntry(handle, sliceEntry)).toString('utf8') : '';
        let picture = null;
        for (const plate of plateCandidates(sliceInfo, gcodeFile)) {
            const entry = entries.get(`Metadata/plate_${plate}.png`);
            if (entry) {
                picture = await readEntry(handle, entry);
                break;
            }
        }
        return { picture, ...metadata };
    } finally {
        await handle.close();
    }
}

module.exports = {
    parseModelMetadata,
    plateCandidates,
    readPreview,
};
