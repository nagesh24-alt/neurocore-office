const assert = require("node:assert/strict");
const express = require("express");
const fs = require("node:fs/promises");
const path = require("node:path");
const test = require("node:test");
const zlib = require("node:zlib");
const { Document, Packer, Paragraph, TextRun } = require("docx");
const mammoth = require("mammoth");
const { PDFDocument } = require("pdf-lib");
const pdfValidation = require("../middleware/validationMiddleware");
const { validatePptxBuffer } = require("../middleware/pptxValidation");
const upload = require("../middleware/uploadMiddleware");

const presentationContentType = "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml";
const relationshipsNamespace = "http://schemas.openxmlformats.org/package/2006/relationships";
const officeDocumentRelationship = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";

function createPptx(options = {}) {
    const contentType = options.contentType || presentationContentType;
    const entries = [
        {
            name: "[Content_Types].xml",
            data: Buffer.from(options.contentTypes || `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="${contentType}"/></Types>`)
        },
        {
            name: "_rels/.rels",
            data: Buffer.from(options.rootRelationships || `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${relationshipsNamespace}"><Relationship Id="rId1" Type="${officeDocumentRelationship}" Target="ppt/presentation.xml"/></Relationships>`)
        },
        {
            name: "ppt/presentation.xml",
            data: Buffer.from(options.presentation || '<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"></p:presentation>')
        },
        {
            name: "ppt/_rels/presentation.xml.rels",
            data: Buffer.from(options.presentationRelationships || `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${relationshipsNamespace}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/></Relationships>`)
        },
        { name: "ppt/slideMasters/slideMaster1.xml", data: Buffer.from("<p:sldMaster/>") }
    ];
    const omitted = new Set(options.omitParts || []);
    const result = entries.filter(entry => !omitted.has(entry.name));
    if (options.extraEntries) {
        result.push(...options.extraEntries);
    }
    return createZip(result);
}

function crc32(buffer) {
    let crc = 0xffffffff;
    for (const byte of buffer) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) {
            crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function createZip(entries) {
    const localRecords = [];
    const centralRecords = [];
    let localOffset = 0;

    for (const entry of entries) {
        const name = Buffer.from(entry.name);
        const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || "");
        const method = entry.method === undefined ? 8 : entry.method;
        const compressed = method === 8 ? zlib.deflateRawSync(data) : data;
        const declaredSize = entry.declaredSize === undefined ? data.length : entry.declaredSize;
        const checksum = crc32(data);
        const flags = entry.flags || 0;
        const local = Buffer.alloc(30 + name.length);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(flags, 6);
        local.writeUInt16LE(method, 8);
        local.writeUInt32LE(checksum, 14);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(declaredSize, 22);
        local.writeUInt16LE(name.length, 26);
        name.copy(local, 30);
        localRecords.push(local, compressed);

        const central = Buffer.alloc(46 + name.length);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(((entry.creatorPlatform || 0) << 8) | 20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(entry.centralFlags === undefined ? flags : entry.centralFlags, 8);
        central.writeUInt16LE(method, 10);
        central.writeUInt32LE(checksum, 16);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(declaredSize, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt32LE(((entry.unixMode || 0) << 16) >>> 0, 38);
        central.writeUInt32LE(localOffset, 42);
        name.copy(central, 46);
        centralRecords.push(central);
        localOffset += local.length + compressed.length;
    }

    const centralDirectory = Buffer.concat(centralRecords);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(centralDirectory.length, 12);
    end.writeUInt32LE(localOffset, 16);
    return Buffer.concat([...localRecords, centralDirectory, end]);
}

function findCentralEntry(buffer, filename) {
    for (let offset = 0; offset < buffer.length - 46; offset += 1) {
        if (buffer.readUInt32LE(offset) !== 0x02014b50) {
            continue;
        }
        const nameLength = buffer.readUInt16LE(offset + 28);
        if (buffer.toString("utf8", offset + 46, offset + 46 + nameLength) === filename) {
            return offset;
        }
    }
    throw new Error(`Missing ZIP central directory entry: ${filename}`);
}

test("accepts a structurally valid PPTX archive", () => {
    assert.doesNotThrow(() => validatePptxBuffer(createPptx()));
});

test("rejects non-ZIP content renamed to .pptx", () => {
    assert.throws(() => validatePptxBuffer(Buffer.from("not a presentation")), /allowed archive size|ZIP archive/);
});

test("rejects archives without required PPTX parts or content type", () => {
    assert.throws(() => validatePptxBuffer(createPptx({ contentType: "application/xml" })), /content type/);
    assert.throws(
        () => validatePptxBuffer(createPptx({ contentTypes: `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="${presentationContentType}"></Types>` })),
        /malformed XML/
    );
    assert.throws(
        () => validatePptxBuffer(createPptx({ omitParts: ["ppt/presentation.xml"] })),
        /required presentation parts/
    );
});

test("rejects malformed XML characters, character data, and DTDs", () => {
    const validTypes = `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="${presentationContentType}"/></Types>`;
    assert.throws(
        () => validatePptxBuffer(createPptx({ contentTypes: validTypes.replace("</Types>", "\u0001</Types>") })),
        /malformed XML/
    );
    assert.throws(
        () => validatePptxBuffer(createPptx({ contentTypes: validTypes.replace("<Override", "]]><Override") })),
        /malformed XML/
    );
    assert.throws(
        () => validatePptxBuffer(createPptx({
            contentTypes: `<!DOCTYPE Types [<!ENTITY external SYSTEM "file:///forbidden">]>${validTypes}`
        })),
        /DTD declarations are not allowed/
    );
});

test("rejects encrypted ZIP entries", () => {
    for (const flags of [0x0001, 0x0040, 0x2000]) {
        const buffer = createPptx({
            extraEntries: [{
                name: `ppt/encrypted-${flags}.bin`,
                data: "encrypted",
                flags: flags === 0x2000 ? 0 : flags,
                centralFlags: flags
            }]
        });
        assert.throws(() => validatePptxBuffer(buffer), /unsupported or malformed ZIP entry/);
    }
});

test("enforces decompression limits before reading required XML", () => {
    assert.throws(
        () => validatePptxBuffer(createPptx({
            extraEntries: [{
                name: "ppt/media/bomb.bin",
                data: Buffer.alloc(1024 * 1024, 65),
                declaredSize: 1
            }]
        })),
        /invalid or oversized compressed data/
    );
});

test("rejects duplicate and unsafe ZIP entry names", () => {
    for (const name of ["ppt/duplicate.bin", "../outside.xml", "/absolute/path.xml", "folder/../../outside.xml", "..\\outside.xml"]) {
        assert.throws(
            () => validatePptxBuffer(createPptx({
                extraEntries: [
                    { name, data: "entry one" },
                    ...(name === "ppt/duplicate.bin" ? [{ name, data: "entry two" }] : [])
                ]
            })),
            name === "ppt/duplicate.bin" ? /duplicate ZIP entry name/ : /unsafe.*ZIP entry name/
        );
    }
});

test("rejects symbolic-link ZIP entries", () => {
    assert.throws(
        () => validatePptxBuffer(createPptx({
            extraEntries: [{
                name: "ppt/media/link",
                data: "target",
                creatorPlatform: 3,
                unixMode: 0o120777
            }]
        })),
        /symbolic-link/
    );
});

test("rejects corrupted CRC values and overlapping ZIP entries", () => {
    const corruptCrc = createPptx();
    const contentTypesCentral = findCentralEntry(corruptCrc, "[Content_Types].xml");
    const contentTypesLocal = corruptCrc.readUInt32LE(contentTypesCentral + 42);
    corruptCrc.writeUInt32LE(corruptCrc.readUInt32LE(contentTypesCentral + 16) ^ 1, contentTypesCentral + 16);
    corruptCrc.writeUInt32LE(corruptCrc.readUInt32LE(contentTypesLocal + 14) ^ 1, contentTypesLocal + 14);
    assert.throws(() => validatePptxBuffer(corruptCrc), /corrupted ZIP entry/);

    const overlapping = createPptx();
    const firstCentral = findCentralEntry(overlapping, "[Content_Types].xml");
    const firstLocal = overlapping.readUInt32LE(firstCentral + 42);
    overlapping.writeUInt32LE(overlapping.readUInt32LE(firstCentral + 20) + 1, firstCentral + 20);
    overlapping.writeUInt32LE(overlapping.readUInt32LE(firstLocal + 18) + 1, firstLocal + 18);
    assert.throws(() => validatePptxBuffer(overlapping), /overlapping ZIP entries/);
});

test("requires package relationships and verifies their targets exist", () => {
    assert.throws(
        () => validatePptxBuffer(createPptx({ omitParts: ["_rels/.rels"] })),
        /required presentation parts/
    );
    assert.throws(
        () => validatePptxBuffer(createPptx({
            rootRelationships: `<?xml version="1.0"?><Relationships xmlns="${relationshipsNamespace}"/>`
        })),
        /missing required package relationships/
    );
    assert.throws(
        () => validatePptxBuffer(createPptx({ omitParts: ["ppt/_rels/presentation.xml.rels"] })),
        /required presentation parts/
    );
    assert.throws(
        () => validatePptxBuffer(createPptx({
            presentationRelationships: `<?xml version="1.0"?><Relationships xmlns="${relationshipsNamespace}"/>`
        })),
        /missing required package relationships/
    );
    assert.throws(
        () => validatePptxBuffer(createPptx({
            rootRelationships: `<?xml version="1.0"?><Relationships xmlns="${relationshipsNamespace}"><Relationship Id="rId1" Type="${officeDocumentRelationship}" Target="ppt/missing.xml"/></Relationships>`
        })),
        /missing or unsafe package part/
    );
    assert.throws(
        () => validatePptxBuffer(createPptx({
            presentationRelationships: `<?xml version="1.0"?><Relationships xmlns="${relationshipsNamespace}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/missing.xml"/></Relationships>`
        })),
        /missing or unsafe package part/
    );
});

test("requires the .pptx extension when the PPTX MIME type is supplied", () => {
    const result = validateFile({ originalname: "slides.zip", mimetype: "application/vnd.openxmlformats-officedocument.presentationml.presentation" });
    assert.ok(result instanceof Error);
    assert.match(result.message, /\.pptx extension/);
});

test("removes a rejected PPTX upload from disk", async t => {
    const filename = `invalid-pptx-${Date.now()}-${Math.random().toString(16).slice(2)}.pptx`;
    const uploadsDir = path.join(__dirname, "..", "uploads");
    const app = express();
    app.post("/upload", (req, res) => {
        upload.single("file")(req, res, error => {
            if (error) {
                res.status(400).json({ message: error.message });
                return;
            }
            res.sendStatus(204);
        });
    });

    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.once("listening", resolve);
    });
    t.after(async () => {
        await new Promise((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve());
        });
        const leftover = (await fs.readdir(uploadsDir)).filter(name => name.endsWith(filename));
        await Promise.all(leftover.map(name => fs.unlink(path.join(uploadsDir, name))));
    });

    const form = new FormData();
    form.append("file", new Blob(["not a zip"], {
        type: "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    }), filename);
    const response = await fetch(`http://127.0.0.1:${server.address().port}/upload`, {
        method: "POST",
        body: form
    });

    assert.equal(response.status, 400);
    assert.deepEqual(
        (await fs.readdir(uploadsDir)).filter(name => name.endsWith(filename)),
        []
    );
});

test("accepts ordinary PDF and DOCX uploads", async t => {
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText("PDF upload compatibility");
    const pdfBytes = Buffer.from(await pdf.save());
    const docxBytes = await Packer.toBuffer(new Document({
        sections: [{
            children: [new Paragraph({ children: [new TextRun("DOCX upload compatibility")] })]
        }]
    }));
    const uploadsDir = path.join(__dirname, "..", "uploads");
    const app = express();
    app.post("/upload", (req, res) => {
        upload.single("file")(req, res, error => {
            if (error) {
                res.status(400).json({ message: error.message });
                return;
            }
            res.status(200).json({ filename: req.file.filename });
        });
    });

    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.once("listening", resolve);
    });
    const uploadedFiles = [];
    t.after(async () => {
        await new Promise((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve());
        });
        await Promise.all(uploadedFiles.map(filename => fs.unlink(path.join(uploadsDir, filename))));
    });

    for (const file of [
        { name: `compat-${Date.now()}.pdf`, type: "application/pdf", data: pdfBytes },
        {
            name: `compat-${Date.now()}-${Math.random().toString(16).slice(2)}.docx`,
            type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            data: docxBytes
        }
    ]) {
        const form = new FormData();
        form.append("file", new Blob([file.data], { type: file.type }), file.name);
        const response = await fetch(`http://127.0.0.1:${server.address().port}/upload`, {
            method: "POST",
            body: form
        });
        assert.equal(response.status, 200);
        const result = await response.json();
        uploadedFiles.push(result.filename);
        const uploadedBytes = await fs.readFile(path.join(uploadsDir, result.filename));
        if (file.type === "application/pdf") {
            const parsedPdf = await PDFDocument.load(uploadedBytes);
            assert.equal(parsedPdf.getPageCount(), 1);
        } else {
            const extracted = await mammoth.extractRawText({ buffer: uploadedBytes });
            assert.match(extracted.value, /DOCX upload compatibility/);
        }
    }
});

function validateFile(file) {
    let result;
    pdfValidation(null, file, (error, accepted) => {
        result = error || accepted;
    });
    return result;
}
