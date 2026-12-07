const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const editorSource = fs.readFileSync(
    path.join(__dirname, "..", "public", "pdf-editor.js"),
    "utf8"
);

function createEditorContext() {
    const container = { innerHTML: "" };
    const documentTabs = { children: [] };
    Object.defineProperty(documentTabs, "innerHTML", {
        set() {
            this.children = [];
        }
    });
    documentTabs.appendChild = function appendChild(child) {
        this.children.push(child);
    };
    const unsavedCloseModal = { style: { display: "none" } };
    const unsavedCloseFilename = { textContent: "" };
    const unsavedCloseCancelButton = { disabled: false };
    const unsavedCloseDiscardButton = { disabled: false };
    const unsavedCloseSaveButton = { disabled: false };
    const elements = {
        ncDocumentTabs: documentTabs,
        ncUnsavedCloseModal: unsavedCloseModal,
        ncUnsavedCloseFilename: unsavedCloseFilename,
        ncUnsavedCloseCancelButton: unsavedCloseCancelButton,
        ncUnsavedCloseDiscardButton: unsavedCloseDiscardButton,
        ncUnsavedCloseSaveButton: unsavedCloseSaveButton
    };
    function createElement(tagName) {
        return {
            tagName,
            children: [],
            attributes: {},
            style: {},
            setAttribute(name, value) {
                this.attributes[name] = value;
            },
            appendChild(child) {
                this.children.push(child);
            }
        };
    }
    function createClassList() {
        const classes = new Set();
        return {
            toggle(name, force) {
                if (force) classes.add(name);
                else classes.delete(name);
            },
            contains(name) {
                return classes.has(name);
            }
        };
    }

    const pageInput = {
        value: "1",
        max: "1",
        disabled: true,
        validationMessage: "",
        validityReports: 0,
        setCustomValidity(message) {
            this.validationMessage = message;
        },
        reportValidity() {
            this.validityReports++;
            return this.validationMessage === "";
        }
    };
    Object.defineProperty(pageInput, "valueAsNumber", {
        get() {
            return pageInput.value === "" ? NaN : Number(pageInput.value);
        }
    });
    const totalPages = { textContent: "—" };
    const scrolledPages = [];
    const pageWrappers = [];
    const viewport = { classList: createClassList() };
    const singleButton = { classList: createClassList() };
    const continuousButton = { classList: createClassList() };
    const twoPageButton = { classList: createClassList() };
    const bookButton = { classList: createClassList() };
    const context = vm.createContext({
        URL,
        window: {
            addEventListener() {},
            location: { href: "http://localhost/pdf-editor.html?file=A.pdf" },
            history: { replaceState() {} }
        },
        setTimeout() { return 1; },
        clearTimeout() {},
        btoa: binary => Buffer.from(binary, "binary").toString("base64"),
        document: {
            addEventListener() {},
            getElementById(id) {
                if (elements[id]) return elements[id];
                if (id === "ncPagesContainer") return container;
                if (id === "ncCanvasPageInput") return pageInput;
                if (id === "ncCanvasTotalPages") return totalPages;
                if (id === "ncViewportScroll") return viewport;
                if (id === "btnViewSingle") return singleButton;
                if (id === "btnViewContinuous") return continuousButton;
                if (id === "btnViewTwoPage") return twoPageButton;
                if (id === "btnViewBook") return bookButton;
                if (id.startsWith("pdf-page-wrapper-")) {
                    const pageNum = Number(id.slice("pdf-page-wrapper-".length));
                    let wrapper = pageWrappers.find(page => Number(page.dataset.pageNum) === pageNum);
                    if (!wrapper) {
                        wrapper = {
                            dataset: { pageNum: String(pageNum) },
                            classList: createClassList(),
                            offsetParent: {},
                            top: 1000,
                            getBoundingClientRect() {
                                return { top: this.top };
                            },
                            closest(selector) {
                                return selector === ".nc-pdf-spread-row" ? (this.spreadRow || null) : null;
                            },
                            scrollIntoView() {
                                scrolledPages.push(pageNum);
                            }
                        };
                        pageWrappers.push(wrapper);
                    }
                    return wrapper;
                }
                return null;
            },
            createElement,
            querySelectorAll(selector) {
                return selector === ".nc-pdf-page-container" ? pageWrappers : [];
            }
        },
        console: { error() {}, warn() {} }
    });

    vm.runInContext(
        `${editorSource}\nglobalThis.__pdfEditorTest = { pdfState, loadPdfDocument, cleanupPdfDocument, awaitTrackedRenderTask, trackPdfOperation, bytesToBase64, bakeAnnotationsIntoPdf, savePdfWorkspace, createPdfDocumentState, captureActivePdfDocumentState, markDocumentDirty, saveAnnotation, removeAnnotation, eraseAnnotationAtPoint, switchDocumentFile, renderDocumentTabs, closeDocumentTab, cancelDocumentClose, discardAndCloseDocumentTab, saveAndCloseDocumentTab, handlePageInputKeydown, handleViewportScroll, nextPage, prevPage, scrollToPage, setViewMode, updatePageCounters, getSpreadPages, getSpreadStartPage, get pendingScrollPage() { return pendingScrollPage; }, set pendingScrollPage(pageNum) { pendingScrollPage = pageNum; } };`,
        context
    );

    context.loadBackendAnnotations = async () => {};
    context.renderAllPages = async () => {};
    context.renderThumbnails = async () => {};
    context.loadDocumentMetadata = async () => {};
    context.showToast = () => {};

    return {
        context,
        container,
        pageInput,
        totalPages,
        scrolledPages,
        pageWrappers,
        viewport,
        singleButton,
        continuousButton,
        twoPageButton,
        bookButton,
        documentTabs,
        unsavedCloseModal,
        unsavedCloseFilename,
        unsavedCloseCancelButton,
        unsavedCloseDiscardButton,
        unsavedCloseSaveButton,
        api: context.__pdfEditorTest
    };
}

function configurePdfSaveMocks(context, { deferPdfFetch = false } = {}) {
    const pdfRequests = [];
    const saveRequests = [];
    const drawnText = [];
    const warnings = [];
    let resolvePdfFetch;

    function createPdfDocument() {
        return {
            addPage() {
                return page;
            },
            async embedFont(fontName) {
                return fontName;
            },
            getPageCount() {
                return 1;
            },
            getPage() {
                return page;
            },
            async save() {
                return Uint8Array.from([1, 2, 3]);
            }
        };
    }

    const page = {
        getSize() {
            return { width: 595, height: 842 };
        },
        drawText(text) {
            drawnText.push(text);
        },
        drawRectangle() {},
        drawLine() {},
        drawImage() {}
    };

    context.window.PDFLib = {
        PDFDocument: {
            load: async () => createPdfDocument(),
            create: async () => createPdfDocument()
        },
        rgb: (...values) => values,
        StandardFonts: {
            Helvetica: "Helvetica",
            HelveticaBold: "HelveticaBold",
            TimesRoman: "TimesRoman",
            Courier: "Courier"
        }
    };
    context.console.warn = (...args) => warnings.push(args);
    context.fetch = async (url, options = {}) => {
        if (options.method === "POST") {
            saveRequests.push({
                url,
                body: JSON.parse(options.body)
            });
            return {
                ok: true,
                async json() {
                    return { success: true };
                }
            };
        }

        pdfRequests.push(url);
        const response = {
            ok: true,
            async arrayBuffer() {
                return Uint8Array.from([37, 80, 68, 70, 45]).buffer;
            }
        };
        if (deferPdfFetch) {
            return new Promise(resolve => {
                resolvePdfFetch = () => resolve(response);
            });
        }
        return response;
    };

    return {
        pdfRequests,
        saveRequests,
        drawnText,
        warnings,
        resolvePdfFetch() {
            assert.equal(typeof resolvePdfFetch, "function");
            resolvePdfFetch();
        }
    };
}

function addOpenDocument(api, filename, overrides = {}) {
    const documentState = {
        ...api.createPdfDocumentState(),
        ...overrides
    };
    api.pdfState.openDocuments.set(filename, documentState);
    api.pdfState.openDocumentTabs.push(filename);
    return documentState;
}

test("shows the existing error UI and skips the PDF request when PDF.js is unavailable", async () => {
    const { api, container } = createEditorContext();

    await api.loadPdfDocument("document.pdf");

    assert.match(container.innerHTML, /PDF\.js failed to load/);
});

test("encodes large PDF byte arrays without exceeding the call stack", () => {
    const { api } = createEditorContext();
    const bytes = Uint8Array.from({ length: 200000 }, (_, index) => index % 256);

    assert.equal(
        api.bytesToBase64(bytes),
        Buffer.from(bytes).toString("base64")
    );
});

test("page input navigates through scrollToPage and counters follow viewport scrolling", () => {
    const { api, context, pageInput, totalPages, scrolledPages } = createEditorContext();
    api.pdfState.numPages = 13;
    api.updatePageCounters();

    assert.equal(pageInput.disabled, false);
    assert.equal(pageInput.max, "13");
    assert.equal(totalPages.textContent, 13);

    pageInput.value = "7";
    let prevented = false;
    api.handlePageInputKeydown({
        key: "Enter",
        preventDefault() {
            prevented = true;
        }
    });

    assert.equal(prevented, true);
    assert.equal(api.pdfState.currentPage, 7);
    assert.equal(pageInput.value, "7");
    assert.deepEqual(scrolledPages, [7]);

    api.nextPage();
    assert.equal(pageInput.value, "8");
    api.prevPage();
    assert.equal(pageInput.value, "7");

    context.document.getElementById("pdf-page-wrapper-9").top = 100;
    api.pendingScrollPage = null; // Simulate a manual scroll overriding the earlier smooth navigation.
    api.handleViewportScroll();

    assert.equal(api.pdfState.currentPage, 9);
    assert.equal(pageInput.value, "9");
});

test("page input rejects empty, fractional, and out-of-range values", () => {
    const { api, pageInput, scrolledPages } = createEditorContext();
    api.pdfState.numPages = 13;
    api.pdfState.currentPage = 4;
    api.updatePageCounters();

    for (const value of ["", "0", "-1", "1.5", "14"]) {
        pageInput.value = value;
        api.handlePageInputKeydown({
            key: "Enter",
            preventDefault() {}
        });

        assert.equal(api.pdfState.currentPage, 4);
        assert.match(pageInput.validationMessage, /between 1 and 13/);
    }

    assert.deepEqual(scrolledPages, []);
    assert.equal(pageInput.validityReports, 5);
});

test("view mode switches preserve the current page and update viewport and buttons", () => {
    const { api, context, viewport, singleButton, continuousButton, scrolledPages, pageWrappers } = createEditorContext();
    api.pdfState.currentPage = 5;
    api.pdfState.numPages = 8;
    for (let pageNum = 1; pageNum <= api.pdfState.numPages; pageNum++) {
        context.document.getElementById(`pdf-page-wrapper-${pageNum}`);
    }

    const pageFive = pageWrappers.find(page => page.dataset.pageNum === "5");
    const pageSix = pageWrappers.find(page => page.dataset.pageNum === "6");
    pageFive.top = 400;
    pageSix.top = 100;
    pageSix.offsetParent = null;

    api.setViewMode("single");

    assert.equal(api.pdfState.viewMode, "single");
    assert.equal(viewport.classList.contains("single-page-mode"), true);
    assert.equal(singleButton.classList.contains("active"), true);
    assert.equal(continuousButton.classList.contains("active"), false);
    assert.equal(api.pdfState.currentPage, 5);
    assert.equal(pageFive.classList.contains("active-page"), true);
    assert.equal(pageWrappers.find(page => page.dataset.pageNum === "1").classList.contains("active-page"), false);
    assert.deepEqual(scrolledPages, [5]);

    api.handleViewportScroll();
    assert.equal(api.pdfState.currentPage, 5);

    api.nextPage();
    pageSix.offsetParent = {};
    assert.equal(api.pdfState.currentPage, 6);
    assert.equal(pageFive.classList.contains("active-page"), false);
    assert.equal(pageSix.classList.contains("active-page"), true);

    api.setViewMode("continuous");

    assert.equal(api.pdfState.viewMode, "continuous");
    assert.equal(viewport.classList.contains("single-page-mode"), false);
    assert.equal(singleButton.classList.contains("active"), false);
    assert.equal(continuousButton.classList.contains("active"), true);
    assert.equal(api.pdfState.currentPage, 6);
    assert.deepEqual(scrolledPages, [5, 6, 6]);
});

test("two-page mode groups pages 1-2, 3-4 and navigates by spreads", () => {
    const { api, context, scrolledPages, twoPageButton, bookButton } = createEditorContext();
    api.pdfState.numPages = 7;
    for (let pageNum = 1; pageNum <= api.pdfState.numPages; pageNum++) {
        context.document.getElementById(`pdf-page-wrapper-${pageNum}`);
    }
    assert.deepEqual(
        JSON.parse(JSON.stringify(api.getSpreadPages(7, "two-page"))),
        [[1, 2], [3, 4], [5, 6], [7]]
    );

    api.pdfState.currentPage = 1;
    api.setViewMode("two-page");
    assert.equal(api.pdfState.currentPage, 1);
    assert.equal(twoPageButton.classList.contains("active"), true);
    assert.equal(bookButton.classList.contains("active"), false);
    api.nextPage();
    assert.equal(api.pdfState.currentPage, 3);
    api.nextPage();
    assert.equal(api.pdfState.currentPage, 5);
    api.nextPage();
    assert.equal(api.pdfState.currentPage, 7);
    api.prevPage();
    assert.equal(api.pdfState.currentPage, 5);
    api.prevPage();
    assert.equal(api.pdfState.currentPage, 3);

    // Direct thumbnail/page selection retains the selected page while opening its spread.
    api.scrollToPage(4);
    assert.equal(api.pdfState.currentPage, 4);
    assert.deepEqual(scrolledPages, [1, 3, 5, 7, 5, 3, 4]);
    assert.equal(context.document.getElementById("pdf-page-wrapper-4").classList.contains("active-page"), true);
});

test("book view separates page 1, then navigates spreads 2-3, 4-5, etc", () => {
    const { api, bookButton, twoPageButton, scrolledPages } = createEditorContext();
    api.pdfState.numPages = 7;
    assert.deepEqual(
        JSON.parse(JSON.stringify(api.getSpreadPages(7, "book"))),
        [[1], [2, 3], [4, 5], [6, 7]]
    );

    api.setViewMode("book");
    assert.equal(bookButton.classList.contains("active"), true);
    assert.equal(twoPageButton.classList.contains("active"), false);
    api.nextPage();
    assert.equal(api.pdfState.currentPage, 2);
    api.nextPage();
    assert.equal(api.pdfState.currentPage, 4);
    api.prevPage();
    assert.equal(api.pdfState.currentPage, 2);
    api.prevPage();
    assert.equal(api.pdfState.currentPage, 1);
    api.prevPage();
    assert.equal(api.pdfState.currentPage, 1);

    api.scrollToPage(3);
    assert.equal(api.pdfState.currentPage, 3);
    api.nextPage();
    assert.equal(api.pdfState.currentPage, 4);
    assert.deepEqual(scrolledPages, [1, 2, 4, 2, 1, 3, 4]);
});

test("scroll tracking preserves the selected page within a visible spread", () => {
    const { api, context, pageWrappers } = createEditorContext();
    api.pdfState.numPages = 6;
    for (let pageNum = 1; pageNum <= 6; pageNum++) {
        context.document.getElementById(`pdf-page-wrapper-${pageNum}`);
    }
    const pageFive = pageWrappers.find(page => page.dataset.pageNum === "5");
    const pageSix = pageWrappers.find(page => page.dataset.pageNum === "6");
    const row = { querySelectorAll: () => [pageFive, pageSix] };
    pageFive.spreadRow = row;
    pageSix.spreadRow = row;
    pageFive.top = 100;
    pageSix.top = 100;
    api.pdfState.viewMode = "two-page";
    api.pdfState.currentPage = 6;

    api.handleViewportScroll();
    assert.equal(api.pdfState.currentPage, 6);

    api.pdfState.currentPage = 3;
    api.handleViewportScroll();
    assert.equal(api.pdfState.currentPage, 5);
});

test("a stale loading task cannot replace a newer document", async () => {
    const { context, api } = createEditorContext();
    const loads = [];

    context.window.pdfjsLib = {
        getDocument({ url }) {
            let resolve;
            const promise = new Promise(resolvePromise => {
                resolve = resolvePromise;
            });
            const task = {
                promise,
                destroy: async () => {}
            };
            loads.push({ url, resolve, task });
            return task;
        }
    };

    const firstLoad = api.loadPdfDocument("first.pdf");
    await new Promise(resolve => setImmediate(resolve));
    const secondLoad = api.loadPdfDocument("second.pdf");
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(loads.length, 2);
    const secondDocument = { numPages: 1, destroy: async () => {} };
    loads[1].resolve(secondDocument);
    await secondLoad;

    let staleDocumentDestroyed = false;
    loads[0].resolve({
        numPages: 9,
        async destroy() {
            staleDocumentDestroyed = true;
        }
    });
    await firstLoad;

    assert.equal(api.pdfState.pdfDoc, secondDocument);
    assert.equal(api.pdfState.loadingTask, null);
    assert.equal(staleDocumentDestroyed, true);
});

test("reload waits for active render tasks before destroying the current document", async () => {
    const { context, api } = createEditorContext();
    const events = [];
    let rejectRender;
    let resolveOperation;
    const oldDocument = {
        numPages: 1,
        async destroy() {
            events.push("destroy-document");
        }
    };
    const renderTask = {
        promise: new Promise((resolve, reject) => {
            rejectRender = reject;
        }),
        cancel() {
            events.push("cancel-render");
            rejectRender(new Error("Rendering cancelled"));
        }
    };
    const renderPromise = api.awaitTrackedRenderTask(renderTask).catch(() => {});
    const operationPromise = new Promise(resolve => {
        resolveOperation = resolve;
    });
    const trackedOperation = api.trackPdfOperation(operationPromise);
    api.pdfState.pdfDoc = oldDocument;
    api.pdfState.numPages = 1;
    api.pdfState.renderTasks.set(renderTask, renderTask);

    context.window.pdfjsLib = {
        getDocument() {
            events.push("load-document");
            return {
                promise: Promise.resolve({ numPages: 1, destroy: async () => {} }),
                destroy: async () => {}
            };
        }
    };

    const reload = api.loadPdfDocument("next.pdf");
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(events, ["cancel-render"]);

    resolveOperation();
    await Promise.all([reload, renderPromise, trackedOperation]);

    assert.deepEqual(events, ["cancel-render", "destroy-document", "load-document"]);
});

test("saving keeps the initiating document and annotation snapshot when the active document changes", async () => {
    const { context, api } = createEditorContext();
    const mocks = configurePdfSaveMocks(context, { deferPdfFetch: true });
    const annotationsA = {
        1: [{ id: "a-text", type: "text", text: "A annotation", x: 10, y: 20 }]
    };

    api.pdfState.filename = "A.pdf";
    api.pdfState.annotations = annotationsA;
    const savePromise = api.savePdfWorkspace();

    assert.deepEqual(mocks.pdfRequests, ["/pdf/A.pdf"]);

    api.pdfState.filename = "B.pdf";
    api.pdfState.annotations = {
        1: [{ id: "b-text", type: "text", text: "B annotation", x: 30, y: 40 }]
    };
    annotationsA[1][0].text = "Changed after snapshot";
    mocks.resolvePdfFetch();
    await savePromise;

    assert.deepEqual(mocks.warnings, []);
    assert.deepEqual(mocks.drawnText, ["A annotation"]);
    assert.equal(mocks.saveRequests.length, 1);
    assert.equal(mocks.saveRequests[0].body.originalFilename, "A.pdf");
    assert.deepEqual(mocks.saveRequests[0].body.annotations, {
        1: [{ id: "a-text", type: "text", text: "A annotation", x: 10, y: 20 }]
    });
});

test("independent saves bake and post the annotations for their own documents", async () => {
    const { context, api } = createEditorContext();
    const mocks = configurePdfSaveMocks(context);

    api.pdfState.filename = "A.pdf";
    api.pdfState.annotations = {
        1: [{ id: "a-text", type: "text", text: "A annotation", x: 10, y: 20 }]
    };
    await api.savePdfWorkspace();

    api.pdfState.filename = "B.pdf";
    api.pdfState.annotations = {
        1: [{ id: "b-text", type: "text", text: "B annotation", x: 30, y: 40 }]
    };
    await api.savePdfWorkspace();

    assert.deepEqual(mocks.warnings, []);
    assert.deepEqual(mocks.pdfRequests, ["/pdf/A.pdf", "/pdf/B.pdf"]);
    assert.deepEqual(mocks.drawnText, ["A annotation", "B annotation"]);
    assert.deepEqual(mocks.saveRequests.map(request => request.body.originalFilename), ["A.pdf", "B.pdf"]);
    assert.deepEqual(mocks.saveRequests.map(request => request.body.annotations[1][0].text), [
        "A annotation",
        "B annotation"
    ]);
});

test("save falls back to annotations when baking fails and preserves response handling", async () => {
    const { context, api } = createEditorContext();
    const saveRequests = [];
    const requestedUrls = [];
    const toastMessages = [];
    context.window.PDFLib = null;
    context.fetch = async (url, options) => {
        requestedUrls.push(url);
        if (url === "/api/pdf/save-workspace") {
            return { ok: false };
        }

        saveRequests.push(JSON.parse(options.body));
        return {
            ok: true,
            async json() {
                return { success: true };
            }
        };
    };
    context.showToast = message => toastMessages.push(message);
    api.pdfState.filename = "fallback.pdf";
    api.pdfState.annotations = {
        1: [{ id: "text", type: "text", text: "Retained annotation", x: 5, y: 6 }]
    };

    await api.savePdfWorkspace();

    assert.deepEqual(requestedUrls, ["/api/pdf/save-workspace", "/pdf/save-workspace"]);
    assert.equal(saveRequests.length, 1);
    assert.equal(saveRequests[0].originalFilename, "fallback.pdf");
    assert.deepEqual(saveRequests[0].annotations[1].map(annotation => annotation.text), ["Retained annotation"]);
    assert.equal(saveRequests[0].pdfBase64, null);
    assert.ok(toastMessages.includes("Document saved with all edits and annotations!"));
});

test("annotation additions, updates, removals, and erasing mark only their document dirty", () => {
    const { context, api, documentTabs } = createEditorContext();
    const documentState = addOpenDocument(api, "A.pdf");
    api.pdfState.filename = "A.pdf";
    api.pdfState.annotations = {};
    context.renderSinglePageCanvas = () => {};

    api.saveAnnotation(1, { id: "annotation", type: "text", text: "First" });
    assert.equal(documentState.isDirty, true);
    assert.equal(documentState.annotationRevision, 1);
    assert.equal(documentTabs.children[0].className, "nc-document-tab-group active");
    assert.equal(documentTabs.children[0].children[0].children[2].style.display, "");

    api.saveAnnotation(1, { id: "annotation", type: "text", text: "Updated" });
    assert.equal(documentState.annotationRevision, 2);

    api.removeAnnotation(1, "annotation");
    assert.equal(documentState.annotationRevision, 3);
    assert.deepEqual(JSON.parse(JSON.stringify(api.pdfState.annotations[1])), []);

    api.pdfState.annotations[1] = [{ id: "erased", x: 10, y: 20 }];
    api.eraseAnnotationAtPoint(1, 10, 20);
    assert.equal(documentState.annotationRevision, 4);
    assert.deepEqual(JSON.parse(JSON.stringify(api.pdfState.annotations[1])), []);

    const otherDocument = addOpenDocument(api, "B.pdf");
    assert.equal(otherDocument.isDirty, false);
    assert.equal(otherDocument.annotationRevision, 0);
});

test("switching documents preserves dirty state and annotations per document", async () => {
    const { context, api } = createEditorContext();
    const documentStateA = addOpenDocument(api, "A.pdf");
    api.pdfState.filename = "A.pdf";
    api.pdfState.loadedDocumentFilename = "A.pdf";
    api.pdfState.pdfDoc = { async destroy() {} };
    api.pdfState.annotations = {};
    context.window.pdfjsLib = {
        getDocument() {
            return {
                promise: Promise.resolve({ numPages: 1, async destroy() {} }),
                async destroy() {}
            };
        }
    };
    api.saveAnnotation(1, { id: "a-text", type: "text", text: "A changes" });

    await api.switchDocumentFile("B.pdf");

    assert.equal(documentStateA.isDirty, true);
    assert.equal(documentStateA.annotations[1][0].text, "A changes");
    assert.equal(api.pdfState.filename, "B.pdf");
    assert.equal(api.pdfState.openDocuments.get("B.pdf").isDirty, false);
    assert.deepEqual(JSON.parse(JSON.stringify(api.pdfState.annotations)), {});
});

test("saving during tab cleanup uses the target document annotations, not the previous tab", async () => {
    const { context, api } = createEditorContext();
    const annotationsA = { 1: [{ id: "a-text", type: "text", text: "A" }] };
    const annotationsB = { 1: [{ id: "b-text", type: "text", text: "B" }] };
    addOpenDocument(api, "A.pdf", { annotations: annotationsA });
    addOpenDocument(api, "B.pdf", { annotations: annotationsB });
    api.pdfState.filename = "A.pdf";
    api.pdfState.loadedDocumentFilename = "A.pdf";
    api.pdfState.pdfDoc = {
        destroy() {
            return new Promise(resolve => {
                context.resolveOldPdfCleanup = resolve;
            });
        }
    };
    api.pdfState.annotations = annotationsA;
    context.window.pdfjsLib = {
        getDocument() {
            return {
                promise: Promise.resolve({ numPages: 1, async destroy() {} }),
                async destroy() {}
            };
        }
    };
    context.window.PDFLib = null;
    const saveRequests = [];
    context.fetch = async (url, options) => {
        saveRequests.push(JSON.parse(options.body));
        return {
            ok: true,
            async json() {
                return { success: true };
            }
        };
    };

    const switchPromise = api.switchDocumentFile("B.pdf");
    assert.equal(api.pdfState.filename, "B.pdf");
    assert.equal(api.pdfState.annotations[1][0].text, "B");
    assert.equal(await api.savePdfWorkspace(), true);
    assert.equal(saveRequests[0].originalFilename, "B.pdf");
    assert.equal(saveRequests[0].annotations[1][0].text, "B");

    context.resolveOldPdfCleanup();
    await switchPromise;
});

test("successful save clears dirty only for the saved annotation revision", async () => {
    const { context, api } = createEditorContext();
    const documentState = addOpenDocument(api, "A.pdf", {
        annotations: { 1: [{ id: "first", type: "text", text: "Saved" }] },
        isDirty: true,
        annotationRevision: 1
    });
    api.pdfState.filename = "A.pdf";
    api.pdfState.annotations = documentState.annotations;
    context.window.PDFLib = null;
    context.fetch = async () => ({
        ok: true,
        async json() {
            return { success: true };
        }
    });

    assert.equal(await api.savePdfWorkspace(), true);
    assert.equal(documentState.isDirty, false);
});

test("failed save leaves the document dirty", async () => {
    const { context, api } = createEditorContext();
    const documentState = addOpenDocument(api, "A.pdf", {
        annotations: { 1: [{ id: "text", type: "text", text: "Unsaved" }] },
        isDirty: true,
        annotationRevision: 1
    });
    api.pdfState.filename = "A.pdf";
    api.pdfState.annotations = documentState.annotations;
    context.window.PDFLib = null;
    context.fetch = async () => {
        throw new Error("network unavailable");
    };

    assert.equal(await api.savePdfWorkspace(), false);
    assert.equal(documentState.isDirty, true);
});

test("successful save does not clear edits made while that save was pending", async () => {
    const { context, api } = createEditorContext();
    const documentState = addOpenDocument(api, "A.pdf", {
        annotations: { 1: [{ id: "first", type: "text", text: "Snapshot" }] },
        isDirty: true,
        annotationRevision: 1
    });
    api.pdfState.filename = "A.pdf";
    api.pdfState.annotations = documentState.annotations;
    context.window.PDFLib = null;

    let resolveSave;
    context.fetch = async () => new Promise(resolve => {
        resolveSave = resolve;
    });

    const savePromise = api.savePdfWorkspace();
    await new Promise(resolve => setImmediate(resolve));
    api.saveAnnotation(1, { id: "second", type: "text", text: "Changed during save" });
    resolveSave({
        ok: true,
        async json() {
            return { success: true };
        }
    });
    assert.equal(await savePromise, true);
    assert.equal(documentState.isDirty, true);
    assert.equal(documentState.annotationRevision, 2);
});

test("dirty tab close offers cancel or discard without closing the active document", async () => {
    const { api, unsavedCloseModal, unsavedCloseFilename } = createEditorContext();
    addOpenDocument(api, "A.pdf", { isDirty: true, annotationRevision: 1 });
    addOpenDocument(api, "B.pdf");
    api.pdfState.filename = "B.pdf";

    assert.equal(api.closeDocumentTab("A.pdf"), false);
    assert.equal(api.pdfState.pendingCloseFilename, "A.pdf");
    assert.equal(unsavedCloseFilename.textContent, "A.pdf");
    assert.equal(unsavedCloseModal.style.display, "flex");
    assert.equal(api.cancelDocumentClose(), true);
    assert.equal(api.pdfState.openDocuments.has("A.pdf"), true);

    api.closeDocumentTab("A.pdf");
    assert.equal(await api.discardAndCloseDocumentTab(), true);
    assert.equal(api.pdfState.openDocuments.has("A.pdf"), false);
    assert.deepEqual(JSON.parse(JSON.stringify(api.pdfState.openDocumentTabs)), ["B.pdf"]);
    assert.equal(api.pdfState.filename, "B.pdf");
});

test("closing the active tab is blocked while an inline text edit is open", () => {
    const { api, unsavedCloseModal } = createEditorContext();
    addOpenDocument(api, "A.pdf");
    api.pdfState.filename = "A.pdf";
    api.pdfState.activeTextEditTarget = { id: "editing" };

    assert.equal(api.closeDocumentTab("A.pdf"), false);
    assert.equal(api.pdfState.openDocuments.has("A.pdf"), true);
    assert.equal(unsavedCloseModal.style.display, "none");
});

test("saving a dirty inactive tab closes only that tab after success", async () => {
    const { context, api } = createEditorContext();
    const documentState = addOpenDocument(api, "A.pdf", {
        annotations: { 1: [{ id: "a-text", type: "text", text: "A saved" }] },
        isDirty: true,
        annotationRevision: 1
    });
    addOpenDocument(api, "B.pdf");
    api.pdfState.filename = "B.pdf";
    api.pdfState.annotations = {};
    context.window.PDFLib = null;
    const saveRequests = [];
    context.fetch = async (url, options) => {
        saveRequests.push(JSON.parse(options.body));
        return {
            ok: true,
            async json() {
                return { success: true };
            }
        };
    };

    api.closeDocumentTab("A.pdf");
    assert.equal(await api.saveAndCloseDocumentTab(), true);

    assert.equal(documentState.isDirty, false);
    assert.equal(saveRequests[0].originalFilename, "A.pdf");
    assert.deepEqual(JSON.parse(JSON.stringify(api.pdfState.openDocumentTabs)), ["B.pdf"]);
    assert.equal(api.pdfState.filename, "B.pdf");
    assert.equal(api.pdfState.openDocuments.has("A.pdf"), false);
});

test("failed save from the close prompt keeps the dirty tab open", async () => {
    const { context, api, unsavedCloseModal } = createEditorContext();
    const documentState = addOpenDocument(api, "A.pdf", {
        annotations: { 1: [{ id: "a-text", type: "text", text: "Still dirty" }] },
        isDirty: true,
        annotationRevision: 1
    });
    api.pdfState.filename = "A.pdf";
    api.pdfState.annotations = documentState.annotations;
    context.window.PDFLib = null;
    context.fetch = async () => ({
        ok: false,
        async json() {
            return { success: false, message: "Save failed" };
        }
    });

    api.closeDocumentTab("A.pdf");
    assert.equal(await api.saveAndCloseDocumentTab(), false);
    assert.equal(documentState.isDirty, true);
    assert.equal(api.pdfState.openDocuments.has("A.pdf"), true);
    assert.equal(api.pdfState.pendingCloseFilename, "A.pdf");
    assert.equal(unsavedCloseModal.style.display, "flex");
});

test("closing the active tab activates another tab and closing the last shows an empty state", async () => {
    const { api, container } = createEditorContext();
    addOpenDocument(api, "A.pdf");
    addOpenDocument(api, "B.pdf");
    api.pdfState.filename = "A.pdf";

    assert.equal(await api.closeDocumentTab("A.pdf"), true);
    assert.equal(api.pdfState.filename, "B.pdf");
    assert.deepEqual(JSON.parse(JSON.stringify(api.pdfState.openDocumentTabs)), ["B.pdf"]);
    assert.equal(api.pdfState.openDocuments.has("A.pdf"), false);

    assert.equal(await api.closeDocumentTab("B.pdf"), true);
    assert.equal(api.pdfState.filename, null);
    assert.deepEqual(JSON.parse(JSON.stringify(api.pdfState.openDocumentTabs)), []);
    assert.equal(api.pdfState.openDocuments.size, 0);
    assert.match(container.innerHTML, /No PDF document is open/);
    assert.match(container.innerHTML, /openFilePickerModal/);
});
