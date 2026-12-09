const fs = require("node:fs/promises");
const path = require("node:path");
const zlib = require("node:zlib");
const { SaxesParser } = require("saxes");

const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
const MAX_ENTRIES = 4096;
const MAX_ENTRY_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;
const MAX_REQUIRED_XML_BYTES = 4 * 1024 * 1024;
const PRESENTATION_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml";
const RELATIONSHIPS_CONTENT_TYPE = "http://schemas.openxmlformats.org/package/2006/relationships";
const OFFICE_DOCUMENT_RELATIONSHIP = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";

const crcTable = new Uint32Array(256);
for (let index = 0; index < crcTable.length; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
        value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    crcTable[index] = value >>> 0;
}

function crc32(buffer) {
    let value = 0xffffffff;
    for (const byte of buffer) {
        value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
    }
    return (value ^ 0xffffffff) >>> 0;
}

function findEndOfCentralDirectory(buffer) {
    const minOffset = Math.max(0, buffer.length - 22 - 0xffff);
    for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
        if (buffer.readUInt32LE(offset) === 0x06054b50) {
            const commentLength = buffer.readUInt16LE(offset + 20);
            if (offset + 22 + commentLength === buffer.length) {
                return offset;
            }
        }
    }
    throw new Error("PPTX file is not a valid ZIP archive.");
}

function readCentralDirectory(buffer, eocdOffset) {
    const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
    const centralDiskNumber = buffer.readUInt16LE(eocdOffset + 6);
    const entriesOnDisk = buffer.readUInt16LE(eocdOffset + 8);
    const entryCount = buffer.readUInt16LE(eocdOffset + 10);
    const centralSize = buffer.readUInt32LE(eocdOffset + 12);
    const centralOffset = buffer.readUInt32LE(eocdOffset + 16);

    if (
        diskNumber !== 0 ||
        centralDiskNumber !== 0 ||
        entriesOnDisk !== entryCount ||
        entryCount === 0xffff ||
        centralSize === 0xffffffff ||
        centralOffset === 0xffffffff ||
        entryCount > MAX_ENTRIES ||
        centralOffset + centralSize !== eocdOffset
    ) {
        throw new Error("PPTX file has an unsupported or malformed ZIP directory.");
    }

    const entries = [];
    const names = new Set();
    let offset = centralOffset;
    let totalUncompressedBytes = 0;

    for (let index = 0; index < entryCount; index += 1) {
        if (offset + 46 > eocdOffset || buffer.readUInt32LE(offset) !== 0x02014b50) {
            throw new Error("PPTX file has a malformed ZIP directory entry.");
        }

        const flags = buffer.readUInt16LE(offset + 8);
        const method = buffer.readUInt16LE(offset + 10);
        const crc = buffer.readUInt32LE(offset + 16);
        const compressedSize = buffer.readUInt32LE(offset + 20);
        const uncompressedSize = buffer.readUInt32LE(offset + 24);
        const nameLength = buffer.readUInt16LE(offset + 28);
        const extraLength = buffer.readUInt16LE(offset + 30);
        const commentLength = buffer.readUInt16LE(offset + 32);
        const diskStart = buffer.readUInt16LE(offset + 34);
        const creatorPlatform = buffer.readUInt8(offset + 5);
        const externalAttributes = buffer.readUInt32LE(offset + 38);
        const localOffset = buffer.readUInt32LE(offset + 42);
        const recordEnd = offset + 46 + nameLength + extraLength + commentLength;

        if (
            recordEnd > eocdOffset ||
            diskStart !== 0 ||
            compressedSize === 0xffffffff ||
            uncompressedSize === 0xffffffff ||
            localOffset === 0xffffffff ||
            flags & (0x0001 | 0x0040 | 0x2000) ||
            (method !== 0 && method !== 8)
        ) {
            throw new Error("PPTX file contains an unsupported or malformed ZIP entry.");
        }

        const nameBytes = buffer.subarray(offset + 46, offset + 46 + nameLength);
        const name = nameBytes.toString("utf8");
        if (
            !name ||
            name.includes("\0") ||
            name.includes("\\") ||
            name.startsWith("/") ||
            /^[A-Za-z]:/.test(name) ||
            name.split("/").some((part, partIndex, parts) => (
                part === "." ||
                part === ".." ||
                (part === "" && partIndex !== parts.length - 1) ||
                part.includes(":")
            )) ||
            !Buffer.from(name, "utf8").equals(nameBytes) ||
            names.has(name)
        ) {
            throw new Error("PPTX file contains an unsafe, invalid, or duplicate ZIP entry name.");
        }
        const unixMode = externalAttributes >>> 16;
        if ((creatorPlatform === 3 || creatorPlatform === 19) && (unixMode & 0xf000) === 0xa000) {
            throw new Error("PPTX file contains an unsupported symbolic-link ZIP entry.");
        }
        names.add(name);

        const extraStart = offset + 46 + nameLength;
        for (let extraOffset = extraStart; extraOffset < extraStart + extraLength;) {
            if (extraOffset + 4 > extraStart + extraLength) {
                throw new Error("PPTX file contains a malformed ZIP extra field.");
            }
            const extraId = buffer.readUInt16LE(extraOffset);
            const fieldLength = buffer.readUInt16LE(extraOffset + 2);
            extraOffset += 4 + fieldLength;
            if (extraOffset > extraStart + extraLength || extraId === 0x0001) {
                throw new Error("PPTX file contains an unsupported ZIP64 extra field.");
            }
        }

        if (
            uncompressedSize > MAX_ENTRY_UNCOMPRESSED_BYTES ||
            totalUncompressedBytes + uncompressedSize > MAX_TOTAL_UNCOMPRESSED_BYTES
        ) {
            throw new Error("PPTX file exceeds the allowed decompressed size.");
        }
        totalUncompressedBytes += uncompressedSize;

        entries.push({
            name,
            nameBytes,
            flags,
            method,
            crc,
            compressedSize,
            uncompressedSize,
            creatorPlatform,
            externalAttributes,
            localOffset
        });
        offset = recordEnd;
    }

    if (offset !== eocdOffset) {
        throw new Error("PPTX file has a malformed ZIP directory size.");
    }

    return { entries, centralOffset };
}

function readEntryData(buffer, entry, centralOffset) {
    const localOffset = entry.localOffset;
    if (localOffset + 30 > centralOffset || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
        throw new Error("PPTX file contains a malformed ZIP local header.");
    }

    const localFlags = buffer.readUInt16LE(localOffset + 6);
    const localMethod = buffer.readUInt16LE(localOffset + 8);
    const localCrc = buffer.readUInt32LE(localOffset + 14);
    const localCompressedSize = buffer.readUInt32LE(localOffset + 18);
    const localUncompressedSize = buffer.readUInt32LE(localOffset + 22);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const nameStart = localOffset + 30;
    const dataStart = nameStart + localNameLength + localExtraLength;
    const dataEnd = dataStart + entry.compressedSize;

    if (
        localFlags !== entry.flags ||
        localMethod !== entry.method ||
        localNameLength !== entry.nameBytes.length ||
        !buffer.subarray(nameStart, nameStart + localNameLength).equals(entry.nameBytes) ||
        dataStart > centralOffset ||
        dataEnd > centralOffset ||
        (!(entry.flags & 0x0008) && (
            localCrc !== entry.crc ||
            localCompressedSize !== entry.compressedSize ||
            localUncompressedSize !== entry.uncompressedSize
        ))
    ) {
        throw new Error("PPTX file contains a malformed ZIP local header.");
    }

    let data;
    try {
        const compressedData = buffer.subarray(dataStart, dataEnd);
        data = entry.method === 0
            ? compressedData
            : zlib.inflateRawSync(compressedData, {
                maxOutputLength: Math.min(MAX_ENTRY_UNCOMPRESSED_BYTES, entry.uncompressedSize + 1)
            });
    } catch (error) {
        throw new Error("PPTX file contains invalid or oversized compressed data.", { cause: error });
    }

    if (data.length !== entry.uncompressedSize || crc32(data) !== entry.crc) {
        throw new Error("PPTX file contains a corrupted ZIP entry.");
    }

    let recordEnd = dataEnd;
    if (entry.flags & 0x0008) {
        let descriptorOffset = dataEnd;
        const hasSignature = descriptorOffset + 4 <= centralOffset &&
            buffer.readUInt32LE(descriptorOffset) === 0x08074b50;
        if (hasSignature) {
            descriptorOffset += 4;
        }
        if (
            descriptorOffset + 12 > centralOffset ||
            buffer.readUInt32LE(descriptorOffset) !== entry.crc ||
            buffer.readUInt32LE(descriptorOffset + 4) !== entry.compressedSize ||
            buffer.readUInt32LE(descriptorOffset + 8) !== entry.uncompressedSize
        ) {
            throw new Error("PPTX file contains a malformed ZIP data descriptor.");
        }
        recordEnd = descriptorOffset + 12;
    }

    return { data, recordEnd };
}

function assertWellFormedXml(xml) {
    const stack = [];
    const elements = [];
    let root = null;
    const parser = new SaxesParser({ xmlns: true });

    parser.on("doctype", () => {
        throw new Error("PPTX XML DTD declarations are not allowed.");
    });
    parser.on("error", error => {
        throw new Error("PPTX file contains malformed XML.", { cause: error });
    });
    parser.on("opentag", tag => {
        const parent = stack[stack.length - 1];
        const attributes = new Map(
            Object.entries(tag.attributes).map(([name, attribute]) => [name, attribute.value])
        );
        const element = {
            name: tag.name,
            localName: tag.local,
            namespace: tag.uri,
            parentName: parent ? parent.name : null,
            parentNamespace: parent ? parent.namespace : null,
            attributes
        };
        if (!parent) {
            root = element;
        }
        elements.push(element);
        if (!tag.isSelfClosing) {
            stack.push(element);
        }
    });
    parser.on("closetag", tag => {
        if (!tag.isSelfClosing) {
            stack.pop();
        }
    });

    parser.write(xml).close();
    if (!root || stack.length) {
        throw new Error("PPTX file contains malformed XML.");
    }
    return { root, elements };
}

function validateXmlParts(contentTypes, presentation) {
    const contentTypesDocument = assertWellFormedXml(contentTypes.toString("utf8"));
    if (
        contentTypesDocument.root.localName !== "Types" ||
        contentTypesDocument.root.namespace !== "http://schemas.openxmlformats.org/package/2006/content-types"
    ) {
        throw new Error("PPTX file has an invalid [Content_Types].xml file.");
    }

    const hasPresentationType = contentTypesDocument.elements.some(element => (
        element.localName === "Override" &&
        element.namespace === contentTypesDocument.root.namespace &&
        element.parentName === contentTypesDocument.root.name &&
        element.parentNamespace === contentTypesDocument.root.namespace &&
        element.attributes.get("PartName") === "/ppt/presentation.xml" &&
        element.attributes.get("ContentType") === PRESENTATION_CONTENT_TYPE
    ));
    if (!hasPresentationType) {
        throw new Error("PPTX file is missing the presentation content type.");
    }

    const presentationDocument = assertWellFormedXml(presentation.toString("utf8"));
    if (
        presentationDocument.root.localName !== "presentation" ||
        presentationDocument.root.namespace !== "http://schemas.openxmlformats.org/presentationml/2006/main"
    ) {
        throw new Error("PPTX file has an invalid ppt/presentation.xml file.");
    }
}

function getRelationshipEntries(xml) {
    const document = assertWellFormedXml(xml);
    if (document.root.localName !== "Relationships" || document.root.namespace !== RELATIONSHIPS_CONTENT_TYPE) {
        throw new Error("PPTX file contains an invalid relationships part.");
    }
    return document.elements
        .filter(element => (
            element.localName === "Relationship" &&
            element.namespace === document.root.namespace &&
            element.parentName === document.root.name &&
            element.parentNamespace === document.root.namespace
        ))
        .map(element => element.attributes);
}

function resolveRelationshipTarget(target, sourcePart, packageEntries) {
    if (!target || target.includes("\\") || target.includes("\0") || target.includes("?")) {
        throw new Error("PPTX file contains an invalid internal relationship target.");
    }

    let decodedTarget;
    try {
        decodedTarget = decodeURIComponent(target.split("#", 1)[0]);
    } catch (error) {
        throw new Error("PPTX file contains an invalid internal relationship target.", { cause: error });
    }
    if (!decodedTarget || decodedTarget.includes("\\") || decodedTarget.includes("\0")) {
        throw new Error("PPTX file contains an invalid internal relationship target.");
    }

    const resolved = path.posix.normalize(
        decodedTarget.startsWith("/")
            ? decodedTarget.slice(1)
            : path.posix.join(path.posix.dirname(sourcePart), decodedTarget)
    );
    if (!resolved || resolved === "." || resolved === ".." || resolved.startsWith("../") || !packageEntries.has(resolved)) {
        throw new Error("PPTX file contains a relationship to a missing or unsafe package part.");
    }
    return resolved;
}

function validateRelationships(xmlBuffer, sourcePart, packageEntries) {
    const xml = xmlBuffer.toString("utf8");
    const relationships = getRelationshipEntries(xml);
    if (!relationships.length) {
        throw new Error("PPTX file is missing required package relationships.");
    }

    const relationshipIds = new Set();
    for (const relationship of relationships) {
        const id = relationship.get("Id");
        const target = relationship.get("Target");
        const type = relationship.get("Type");
        if (!id || !target || !type || relationshipIds.has(id)) {
            throw new Error("PPTX file contains an invalid package relationship.");
        }
        relationshipIds.add(id);

        if (relationship.get("TargetMode") !== "External") {
            const resolvedTarget = resolveRelationshipTarget(target, sourcePart, packageEntries);
            if (sourcePart === "" && type === OFFICE_DOCUMENT_RELATIONSHIP && resolvedTarget !== "ppt/presentation.xml") {
                throw new Error("PPTX file root relationship does not target its presentation.");
            }
        }
    }

    if (
        sourcePart === "" &&
        !relationships.some(relationship => (
            relationship.get("Type") === OFFICE_DOCUMENT_RELATIONSHIP &&
            relationship.get("TargetMode") !== "External"
        ))
    ) {
        throw new Error("PPTX file is missing its office document relationship.");
    }
}

function validatePptxBuffer(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 22 || buffer.length > MAX_ARCHIVE_BYTES) {
        throw new Error("PPTX file exceeds the allowed archive size or is empty.");
    }

    const eocdOffset = findEndOfCentralDirectory(buffer);
    const { entries, centralOffset } = readCentralDirectory(buffer, eocdOffset);
    if (!entries.length) {
        throw new Error("PPTX file is missing required presentation parts.");
    }
    const intervals = [];
    const entryData = new Map();
    const requiredParts = new Set([
        "[Content_Types].xml",
        "_rels/.rels",
        "ppt/presentation.xml",
        "ppt/_rels/presentation.xml.rels"
    ]);

    for (const entry of entries) {
        if (requiredParts.has(entry.name) && entry.uncompressedSize > MAX_REQUIRED_XML_BYTES) {
            throw new Error("PPTX file contains an oversized required XML part.");
        }
        const { data, recordEnd } = readEntryData(buffer, entry, centralOffset);
        const dataStart = entry.localOffset + 30 +
            buffer.readUInt16LE(entry.localOffset + 26) +
            buffer.readUInt16LE(entry.localOffset + 28);
        intervals.push([entry.localOffset, recordEnd]);
        if (requiredParts.has(entry.name)) {
            if (data.length > MAX_REQUIRED_XML_BYTES) {
                throw new Error("PPTX file contains an oversized required XML part.");
            }
            entryData.set(entry.name, data);
        }
        if (recordEnd > centralOffset || dataStart > recordEnd) {
            throw new Error("PPTX file contains an invalid ZIP entry boundary.");
        }
    }

    intervals.sort((left, right) => left[0] - right[0]);
    for (let index = 1; index < intervals.length; index += 1) {
        if (intervals[index][0] < intervals[index - 1][1]) {
            throw new Error("PPTX file contains overlapping ZIP entries.");
        }
    }

    if (Array.from(requiredParts).some(part => !entryData.has(part))) {
        throw new Error("PPTX file is missing required presentation parts.");
    }
    validateXmlParts(entryData.get("[Content_Types].xml"), entryData.get("ppt/presentation.xml"));
    const packageEntries = new Set(entries.filter(entry => !entry.name.endsWith("/")).map(entry => entry.name));
    validateRelationships(entryData.get("_rels/.rels"), "", packageEntries);
    validateRelationships(
        entryData.get("ppt/_rels/presentation.xml.rels"),
        "ppt/presentation.xml",
        packageEntries
    );
}

async function validatePptxFile(filePath) {
    const stats = await fs.stat(filePath);
    if (!stats.isFile() || stats.size > MAX_ARCHIVE_BYTES) {
        throw new Error("PPTX file exceeds the allowed archive size.");
    }
    const buffer = await fs.readFile(filePath);
    validatePptxBuffer(buffer);
}

module.exports = { validatePptxBuffer, validatePptxFile };
