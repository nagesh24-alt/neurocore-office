const path = require("path");
const fs = require("fs");
const multer = require("multer");
const pdfValidation = require("./validationMiddleware");
const { validatePptxFile } = require("./pptxValidation");

const uploadDir = path.join(__dirname, "..", "uploads");
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, uploadDir);
    },
    filename: (req, file, cb) => {
        const safeOriginalName = path.basename(file.originalname).replace(/[^a-zA-Z0-9._\- ()]/g, "_");
        cb(null, `${Date.now()}-${safeOriginalName}`);
    }
});

const upload = multer({
    storage,
    fileFilter: pdfValidation,
    limits: { fileSize: 50 * 1024 * 1024 } // 50MB limit
});

module.exports = {
    single(fieldName) {
        const uploadSingle = upload.single(fieldName);
        return (req, res, callback) => {
            uploadSingle(req, res, async error => {
                if (error || !req.file || path.extname(req.file.originalname).toLowerCase() !== ".pptx") {
                    callback(error);
                    return;
                }

                try {
                    await validatePptxFile(req.file.path);
                    callback(null);
                } catch (validationError) {
                    try {
                        await fs.promises.unlink(req.file.path);
                    } catch (cleanupError) {
                        callback(new AggregateError(
                            [validationError, cleanupError],
                            "PPTX validation failed and the uploaded file could not be removed."
                        ));
                        return;
                    }
                    callback(validationError);
                }
            });
        };
    }
};