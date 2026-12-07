const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const scriptPath = path.join(__dirname, "..", "public", "script.js");
const source = fs.readFileSync(scriptPath, "utf8");
const styleSource = fs.readFileSync(path.join(__dirname, "..", "public", "style.css"), "utf8");

function extractSection(startMarker, endMarker) {
    const start = source.indexOf(startMarker);
    const end = source.indexOf(endMarker, start);

    assert.notEqual(start, -1, `Could not find ${startMarker} in ${scriptPath}`);
    assert.notEqual(end, -1, `Could not find ${endMarker} in ${scriptPath}`);
    return source.slice(start, end);
}

const searchHelpers = extractSection(
    "let selectionMode = false;",
    "function setProtectedStatusMessage"
);
const dashboardListHelpers = extractSection(
    "let dashboardFilterState =",
    "function displayDashboard("
);

function loadDashboardListContext() {
    const context = vm.createContext({
        checkDateRangeMatch: () => true,
        checkFileSizeMatch: (size, selectedSize) => selectedSize !== "small" || size < 1000
    });

    vm.runInContext(
        `${searchHelpers}\n${dashboardListHelpers}\n` +
        `globalThis.__configure = (query, filters, showAll) => {
            globalDocumentSearchQuery = query;
            Object.assign(dashboardFilterState, filters);
            dashboardShowAllDocuments = showAll;
        };
        globalThis.__getDashboardDocumentList = getDashboardDocumentList;`,
        context,
        { filename: scriptPath }
    );

    return context;
}

function modifiedAt(day) {
    return new Date(Date.UTC(2026, 0, day)).toISOString();
}

test("dashboard recent list filters first, sorts newest first, and caps at seven", () => {
    const context = loadDashboardListContext();
    const eligible = Array.from({ length: 10 }, (_, index) => ({
        name: `Needle-${index + 1}.docx`,
        modified: modifiedAt(index + 1),
        tags: ["keep"],
        addedBy: "Team",
        isProtected: false,
        size: 500
    }));
    const excluded = [
        { ...eligible[0], name: "Needle-wrong-tag.pdf", modified: modifiedAt(20), tags: ["other"] },
        { ...eligible[0], name: "Needle-protected.pdf", modified: modifiedAt(21), isProtected: true },
        { ...eligible[0], name: "Needle-large.pdf", modified: modifiedAt(22), size: 2000 }
    ];
    const files = [...eligible, ...excluded].reverse();
    const originalNames = files.map(file => file.name);

    context.__configure("needle", {
        selectedTags: "keep",
        selectedUser: "Team",
        selectedSize: "small",
        selectedSecurity: "unencrypted"
    }, false);

    const result = context.__getDashboardDocumentList(files);

    assert.equal(result.matchingList.length, 10);
    assert.deepEqual(
        Array.from(result.visibleList, file => file.name),
        [
            "Needle-10.docx",
            "Needle-9.docx",
            "Needle-8.docx",
            "Needle-7.docx",
            "Needle-6.docx",
            "Needle-5.docx",
            "Needle-4.docx"
        ]
    );
    assert.deepEqual(files.map(file => file.name), originalNames);

    context.__configure("needle", {
        selectedTags: "keep",
        selectedUser: "Team",
        selectedSize: "small",
        selectedSecurity: "unencrypted"
    }, true);
    const allMatching = context.__getDashboardDocumentList(files);
    assert.equal(allMatching.visibleList.length, 10);
    assert.equal(allMatching.matchingList.length, 10);
});

test("View all returns every matching document and short lists stay unpadded", () => {
    const context = loadDashboardListContext();
    const files = [
        { name: "Needle-old.pdf", modified: modifiedAt(1) },
        { name: "Needle-new.docx", modified: modifiedAt(2) },
        { name: "Other.pdf", modified: modifiedAt(3) }
    ];

    context.__configure("needle", {}, false);
    assert.deepEqual(
        Array.from(context.__getDashboardDocumentList(files).visibleList, file => file.name),
        ["Needle-new.docx", "Needle-old.pdf"]
    );

    context.__configure("needle", {}, true);
    const result = context.__getDashboardDocumentList(files);
    assert.equal(result.matchingList.length, 2);
    assert.equal(result.visibleList.length, 2);
});

test("recent row controls have row-specific names and expose action-menu state", () => {
    assert.match(source, /aria-label="Select \$\{escapeHtml\(file\.name\)\}"/);
    assert.match(source, /aria-label="\$\{isStarred \? "Unstar" : "Star"\} \$\{escapeHtml\(file\.name\)\}"/);
    assert.match(source, /aria-label="Actions for \$\{escapeHtml\(file\.name\)\}"/);
    assert.match(source, /aria-pressed="\$\{isStarred\}"/);
    assert.match(source, /aria-expanded="false" aria-controls="\$\{actionMenuId\}"/);
    assert.match(source, /button\.setAttribute\("aria-expanded", String\(shouldOpen\)\)/);
    assert.match(source, /button\.setAttribute\("aria-expanded", "false"\)/);
    assert.match(source, /btnElement\.setAttribute\("aria-pressed", String\(isStarred\)\)/);
});

test("recent table reflows its detail columns within narrow viewports", () => {
    assert.match(styleSource, /@media \(max-width: 900px\)[\s\S]*?body \.app-sidebar/);
    assert.match(styleSource, /@media \(max-width: 640px\)[\s\S]*?\.modern-doc-table \.th-modified,[\s\S]*?\.modern-doc-table \.col-size/);
    assert.match(styleSource, /\.modern-doc-table\s*\{\s*width: 100%;\s*min-width: 0;/);
    assert.match(styleSource, /\.doc-mobile-meta\s*\{\s*display: none;/);
    assert.match(styleSource, /doc-mobile-meta\s*\{\s*display: flex;[\s\S]*?justify-content: space-between;/);
    assert.match(styleSource, /\.doc-mobile-size\s*\{\s*flex: 0 0 auto;\s*white-space: nowrap;/);
    assert.match(styleSource, /\.recent-documents-card \.date-text,[\s\S]*?white-space: nowrap;/);
});
