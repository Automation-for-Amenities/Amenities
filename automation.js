const API_BASE_URL = (
    window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost"
)
    ? "http://127.0.0.1:8000"
    : "https://automation-for-amenities-backend.onrender.com";

const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50 MB
const VAULT_DURATION = 3 * 60 * 60 * 1000; // 3 hours
const CAMPUS_DURATION = 3 * 60 * 60 * 1000; // 3 hours
const MAX_ACTIVITY_RECORDS = 100;
const SESSION_STORAGE_KEY = "amenitiesStudentSession";
const ACTIVE_SECTION_KEY = "amenitiesActiveSection";

const ALLOWED_FILE_EXTENSIONS = [
    "pdf", "doc", "docx", "ppt", "pptx", "txt", "jpg", "jpeg", "png"
];

const PRINT_RATES = {
    "Black & White": 2,
    "Colour": 10
};

const ORDER_STATUSES = [
    "Order Placed",
    "Order Confirmed",
    "Processing",
    "Printing",
    "Ready for Collection",
    "Completed"
];

let currentStudentId = null;
let currentStudentName = "Student Name";
let currentRollNumber = "-";
let currentDepartment = "-";
let currentUserKey = "";

let vaultFiles = [];
let lastActiveVaultFile = null;
let savedPdfToVaultId = null;
let vaultTimer = null;

let activityHistory = [];
let printingOrders = [];
let campusSharedFiles = [];
let feedbackEntries = [];
let latestEstimate = null;
let selectedQrOrderId = null;
let isPlacingOrder = false;
let pdfLibraryPromise = null;
let qrLibraryPromise = null;

/* ==========================================
   DOM & UTILITY HELPERS
========================================== */
function el(id) {
    return document.getElementById(id);
}

function escapeHTML(str) {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function formatFileSize(bytes) {
    if (!bytes || bytes <= 0) return "0 Bytes";
    const k = 1024;
    const sizes = ["Bytes", "KB", "MB", "GB"];
    const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
}

function formatRemainingTime(ms) {
    if (ms <= 0) return "Expired";
    const totalSec = Math.floor(ms / 1000);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hrs > 0) return `${hrs}h ${mins}m ${secs}s`;
    if (mins > 0) return `${mins}m ${secs}s`;
    return `${secs}s`;
}

function formatLiveExpiryText(expiryTime, now = Date.now()) {
    const remaining = expiryTime - now;
    if (remaining <= 0) return "Live • Expired";
    return `Live • Expires in ${formatRemainingTime(remaining)}`;
}

function formatDateTime(dateInput) {
    const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true
    });
}

function formatCurrency(amount) {
    const num = Number(amount || 0);
    return "₹" + (Number.isInteger(num) ? String(num) : num.toFixed(2));
}

function generateFileId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
        return "id-" + window.crypto.randomUUID();
    }
    return "id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 9);
}

function generateUniqueOrderCode() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
    return `ORD-${y}${m}${d}-${rand}`;
}

function generateTrackingId() {
    const now = new Date();
    const y = String(now.getFullYear()).slice(-2);
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let suffix = "";
    for (let i = 0; i < 5; i++) {
        suffix += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return `AFA-${y}${m}${d}-${suffix}`;
}

function generateUniqueCollectionCode() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code = "";
    for (let i = 0; i < 8; i++) {
        code += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return `AFA-${code.slice(0, 4)}-${code.slice(4)}`;
}

function getFileExtension(fileOrEntry) {
    const name = typeof fileOrEntry === "string"
        ? fileOrEntry
        : (fileOrEntry?.name || fileOrEntry?.file?.name || "");
    const idx = name.lastIndexOf(".");
    return idx >= 0 ? name.slice(idx + 1).toLowerCase() : "";
}

function isPdfFile(fileOrEntry) {
    const ext = getFileExtension(fileOrEntry);
    const mime = typeof fileOrEntry === "object" && fileOrEntry?.file
        ? fileOrEntry.file.type
        : (fileOrEntry?.type || "");
    return ext === "pdf" || mime === "application/pdf";
}

function isSupportedOrderFile(fileOrEntry) {
    return ALLOWED_FILE_EXTENSIONS.includes(getFileExtension(fileOrEntry));
}

function estimateNonPdfPages(file) {
    if (!file) return 1;
    const ext = getFileExtension(file);
    if (["jpg", "jpeg", "png"].includes(ext)) return 1;
    const approx = Math.ceil((file.size || 1024) / 3500);
    return Math.min(500, Math.max(1, approx));
}

function parsePageSelection(rawInput, totalPages) {
    const maxP = Math.max(1, Number(totalPages) || 1);
    const cleaned = String(rawInput || "All").trim();
    if (!cleaned || cleaned.toLowerCase() === "all") {
        return Array.from({ length: maxP }, function (_, i) { return i + 1; });
    }

    const pagesSet = new Set();
    const parts = cleaned.split(",");
    for (const rawPart of parts) {
        const part = rawPart.trim();
        if (!part) continue;

        if (/^\d+$/.test(part)) {
            const p = parseInt(part, 10);
            if (p < 1 || p > maxP) return null;
            pagesSet.add(p);
        } else if (/^(\d+)\s*-\s*(\d+)$/.test(part)) {
            const match = part.match(/^(\d+)\s*-\s*(\d+)$/);
            const start = parseInt(match[1], 10);
            const end = parseInt(match[2], 10);
            if (start < 1 || end < 1 || start > end || end > maxP) return null;
            for (let p = start; p <= end; p++) pagesSet.add(p);
        } else {
            return null;
        }
    }

    const sorted = Array.from(pagesSet).sort(function (a, b) { return a - b; });
    return sorted.length ? sorted : null;
}

function getEffectiveTotalPages(fileEntry) {
    const detected = Number(fileEntry?.detectedPages || el("detectedPageCount")?.textContent || 0);
    const inputVal = parseInt(el("orderPages")?.value || "", 10);
    if (detected > 0 && (!inputVal || inputVal < detected)) {
        return detected;
    }
    return Math.max(1, inputVal || detected || 1);
}

function createUserKey(roll, dept) {
    return `${String(roll || "").trim().toLowerCase()}::${String(dept || "").trim().toLowerCase()}`;
}

function isOrderOwnedByCurrentUser(order) {
    if (!order) return false;
    if (currentUserKey && order.ownerKey) {
        return order.ownerKey === currentUserKey;
    }
    const orderKey = createUserKey(order.rollNumber, order.department);
    if (currentUserKey && orderKey !== "::") {
        return orderKey === currentUserKey;
    }
    return true;
}

/* ==========================================
   ADDITIONAL PRINT OPTIONS HELPERS
========================================== */
function getAdditionalPrintOptions() {
    const scaleMode = el("orderScale")?.value || "Default";
    const rawPercent = parseInt(el("orderScalePercent")?.value || "100", 10);
    const scalePercent = Number.isFinite(rawPercent) ? Math.min(200, Math.max(10, rawPercent)) : 100;

    return {
        paperSize: el("orderPaperSize")?.value || "A4",
        pagesPerSheet: parseInt(el("orderPagesPerSheet")?.value || "1", 10) || 1,
        margins: el("orderMargins")?.value || "Default",
        scale: scaleMode,
        scalePercent: scaleMode === "Custom" ? scalePercent : 100,
        headersFooters: Boolean(el("orderHeadersFooters")?.checked),
        backgroundGraphics: Boolean(el("orderBackgroundGraphics")?.checked)
    };
}

function toggleCustomScaleInput() {
    const scaleSelect = el("orderScale");
    const scaleInput = el("orderScalePercent");
    if (!scaleSelect || !scaleInput) return;
    scaleInput.style.display = scaleSelect.value === "Custom" ? "block" : "none";
}

function formatScaleLabel(orderOrEst) {
    if (!orderOrEst) return "Default";
    if (orderOrEst.scale === "Custom") {
        return `Custom (${orderOrEst.scalePercent || 100}%)`;
    }
    return orderOrEst.scale || "Default";
}

function normalizeOrderPayload(data, fallback = {}) {
    const extra = data.printOptions || data.print_options || fallback.printOptions || {};
    const pages = Math.max(1, Number(data.pages ?? fallback.pages ?? 1) || 1);
    const copies = Math.max(1, Number(data.copies ?? fallback.copies ?? 1) || 1);
    const printType = data.service || data.print_type || fallback.printType || "Black & White";
    const rawSelected = data.selectedPages ?? data.selected_pages ?? fallback.selectedPages;
    const selectedPages = Array.isArray(rawSelected) && rawSelected.length
        ? rawSelected.map(Number).filter(function (n) { return n >= 1 && n <= pages; })
        : Array.from({ length: pages }, function (_, i) { return i + 1; });

    const rate = PRINT_RATES[printType] ?? 2;
    const computedCost = rate * (selectedPages.length || pages) * copies;
    const roll = data.rollNumber || data.roll_number || fallback.rollNumber || currentRollNumber;
    const dept = data.department || fallback.department || currentDepartment;

    return {
        id: String(data.orderId ?? data.order_id ?? data.id ?? fallback.id ?? generateFileId()),
        orderCode: data.orderCode || data.order_code || fallback.orderCode || "",
        trackingId: data.trackingId || data.tracking_id || fallback.trackingId || "",
        collectionCode: data.collectionCode || data.collection_code || fallback.collectionCode || "",
        fileName: data.documentName || data.document_name || data.fileName || fallback.fileName || "Document",
        pages: pages,
        selectedPages: selectedPages,
        printType: printType,
        copies: copies,
        printSides: data.sides || data.print_sides || fallback.printSides || "Single-sided",
        orientation: data.orientation || fallback.orientation || "Portrait",
        paperSize: data.paperSize ?? data.paper_size ?? extra.paperSize ?? "A4",
        pagesPerSheet: Number(data.pagesPerSheet ?? data.pages_per_sheet ?? extra.pagesPerSheet ?? 1) || 1,
        margins: data.margins ?? extra.margins ?? "Default",
        scale: data.scale ?? extra.scale ?? "Default",
        scalePercent: Number(data.scalePercent ?? data.scale_percent ?? extra.scalePercent ?? 100) || 100,
        headersFooters: Boolean(data.headersFooters ?? data.headers_footers ?? extra.headersFooters ?? true),
        backgroundGraphics: Boolean(data.backgroundGraphics ?? data.background_graphics ?? extra.backgroundGraphics ?? false),
        notes: data.notes ?? fallback.notes ?? "",
        totalCost: Number(data.estimatedCost ?? data.total_cost ?? data.totalCost ?? fallback.totalCost ?? computedCost),
        status: data.status || fallback.status || ORDER_STATUSES[0],
        studentName: data.studentName || data.student_name || fallback.studentName || currentStudentName,
        rollNumber: roll,
        department: dept,
        ownerKey: fallback.ownerKey || createUserKey(roll, dept),
        createdAt: data.createdAt || data.created_at || fallback.createdAt || new Date().toISOString()
    };
}

function upsertOrderRecord(orderObj) {
    const normalized = normalizeOrderPayload(orderObj, orderObj);
    const idx = printingOrders.findIndex(function (o) {
        return String(o.id) === String(normalized.id)
            || (o.trackingId && normalized.trackingId && o.trackingId === normalized.trackingId)
            || (o.orderCode && normalized.orderCode && o.orderCode === normalized.orderCode);
    });
    if (idx >= 0) {
        printingOrders[idx] = Object.assign({}, printingOrders[idx], normalized);
        return printingOrders[idx];
    }
    printingOrders.unshift(normalized);
    return normalized;
}

/* ==========================================
   NAVIGATION & SIDEBAR
========================================== */
function showFeature(sectionId) {
    if (sectionId) {
        sessionStorage.setItem(ACTIVE_SECTION_KEY, sectionId);
    }

    const dashboardHome = el("resultSection");
    if (dashboardHome) dashboardHome.style.display = "none";

    document.querySelectorAll(".feature-section").forEach(function (sec) {
        sec.style.display = "none";
    });

    const target = el(sectionId);
    if (target) {
        target.style.display = "block";
        target.scrollIntoView({ behavior: "smooth", block: "start" });
        if (sectionId === "liveOrderTrackingSection") {
            const selected = getSelectedVaultFile();
            if (selected) renderDocumentPreview(selected);
        }
        if (sectionId === "qrCollectionPassSection") {
            refreshQrOrderDropdown();
        }
        if (sectionId === "costEstimatorSection") {
            renderCostEstimatorView();
        }
        if (sectionId === "campusFileSharingSection") {
            syncCampusFilesFromBackend();
        }
        if (sectionId === "recentActivitySection") {
            syncActivitiesFromBackend();
        }
        if (sectionId === "feedbackSection") {
            syncFeedbackFromBackend();
        }
    }
}

function showDashboard() {
    sessionStorage.setItem(ACTIVE_SECTION_KEY, "resultSection");
    document.querySelectorAll(".feature-section").forEach(function (sec) {
        sec.style.display = "none";
    });
    const dashboardHome = el("resultSection");
    if (dashboardHome) dashboardHome.style.display = "block";
    window.scrollTo({ top: 0, behavior: "smooth" });
}

function toggleSidebar() {
    const sidebar = document.querySelector(".sidebar");
    const toggleBtn = document.querySelector(".mobile-menu-toggle");
    const overlay = document.querySelector(".sidebar-overlay");
    if (!sidebar) return;

    const isOpen = sidebar.classList.toggle("active");
    if (toggleBtn) {
        toggleBtn.classList.toggle("active", isOpen);
        toggleBtn.setAttribute("aria-expanded", String(isOpen));
    }
    if (overlay) overlay.classList.toggle("active", isOpen);
}

function closeSidebar() {
    const sidebar = document.querySelector(".sidebar");
    const toggleBtn = document.querySelector(".mobile-menu-toggle");
    const overlay = document.querySelector(".sidebar-overlay");
    if (!sidebar) return;

    sidebar.classList.remove("active");
    if (toggleBtn) {
        toggleBtn.classList.remove("active", false);
        toggleBtn.setAttribute("aria-expanded", "false");
    }
    if (overlay) overlay.classList.remove("active");
}

document.addEventListener("click", function (event) {
    if (window.innerWidth > 767) return;
    const sidebar = document.querySelector(".sidebar");
    if (!sidebar || !sidebar.classList.contains("active")) return;
    if (!sidebar.contains(event.target) && !event.target.closest(".mobile-menu-toggle, .sidebar-brand")) {
        closeSidebar();
    }
});

function toggleTheme() {
    document.body.classList.toggle("dark-mode");
    updateThemeButton();
}

function updateThemeButton() {
    const icon = el("themeIcon");
    const text = el("themeText");
    const dark = document.body.classList.contains("dark-mode");
    if (icon) icon.className = dark ? "fa-solid fa-sun" : "fa-solid fa-moon";
    if (text) text.textContent = dark ? "Light Mode" : "Dark Mode";
}

/* ==========================================
   ACTIVITY HISTORY
========================================== */
function recordActivity(title, description, icon, timestamp = new Date()) {
    activityHistory.unshift({
        id: generateFileId(),
        title: title,
        description: description,
        icon: icon || "fa-solid fa-circle-info",
        timestamp: timestamp
    });
    if (activityHistory.length > MAX_ACTIVITY_RECORDS) {
        activityHistory = activityHistory.slice(0, MAX_ACTIVITY_RECORDS);
    }
    displayRecentActivities();
}

function iconForActivityTitle(title) {
    const lower = String(title || "").toLowerCase();
    if (lower.includes("login") || lower.includes("logout")) return "fa-solid fa-right-to-bracket";
    if (lower.includes("vault") || lower.includes("upload")) return "fa-solid fa-box-archive";
    if (lower.includes("order")) return "fa-solid fa-print";
    if (lower.includes("campus") || lower.includes("share")) return "fa-solid fa-share-nodes";
    if (lower.includes("feedback")) return "fa-solid fa-comment-dots";
    return "fa-solid fa-clock-rotate-left";
}

async function syncActivitiesFromBackend() {
    if (!currentStudentId) return;
    try {
        const res = await fetch(`${API_BASE_URL}/students/${currentStudentId}/activities`);
        if (!res.ok) return;
        const payload = await res.json();
        const items = Array.isArray(payload?.data) ? payload.data : [];
        if (!items.length) return;

        activityHistory = items.map(function (item) {
            return {
                id: String(item.activity_id ?? generateFileId()),
                title: item.title || item.activity_title || "Activity",
                description: item.description || item.activity_description || "",
                icon: iconForActivityTitle(item.title || item.activity_title),
                timestamp: item.created_at ? new Date(item.created_at) : new Date()
            };
        });
        displayRecentActivities();
    } catch (_) {}
}

function displayRecentActivities() {
    const list = el("recentActivityList");
    const count = el("activityCount");
    if (!list || !count) return;

    count.textContent = String(activityHistory.length);
    if (!activityHistory.length) {
        list.innerHTML = `
            <div class="activity-empty">
                <i class="fa-solid fa-clock"></i>
                <h3>No Recent Activity</h3>
                <p>Your activities will appear here when you upload, download, save or manage files.</p>
            </div>
        `;
        return;
    }

    list.innerHTML = activityHistory.map(function (act) {
        return `
            <div class="activity-card">
                <div class="activity-icon"><i class="${escapeHTML(act.icon)}"></i></div>
                <div class="activity-content">
                    <h3>${escapeHTML(act.title)}</h3>
                    <p>${escapeHTML(act.description)}</p>
                    <small>${escapeHTML(formatDateTime(act.timestamp))}</small>
                </div>
            </div>
        `;
    }).join("");
}

/* ==========================================
   SESSION & LOGIN
========================================== */
function applyStudentSession(student, options = {}) {
    const { showLoginSection = false, logActivity = false } = options;

    currentStudentId = student.student_id ?? null;
    currentStudentName = student.student_name || "Student Name";
    currentRollNumber = student.roll_number || "-";
    currentDepartment = student.department || "-";
    currentUserKey = createUserKey(currentRollNumber, currentDepartment);

    if (el("resul_log")) el("resul_log").textContent = currentStudentName;
    if (el("resul_log1")) el("resul_log1").textContent = currentRollNumber;
    if (el("resul_log2")) el("resul_log2").textContent = currentDepartment;
    if (el("sidebarStudentName")) el("sidebarStudentName").textContent = currentStudentName;

    const loginSec = el("section1");
    const dashSec = el("section2");
    if (showLoginSection) {
        if (loginSec) loginSec.style.display = "flex";
        if (dashSec) dashSec.style.display = "none";
    } else {
        if (loginSec) loginSec.style.display = "none";
        if (dashSec) dashSec.style.display = "block";
    }

    if (logActivity) {
        recordActivity(
            "Student Logged In",
            currentStudentName + " successfully logged into the dashboard.",
            "fa-solid fa-right-to-bracket"
        );
    }

    displayVaultFiles();
    refreshOrderVaultDropdown();
    displayRecentActivities();
    displayOrders();
    renderCostEstimatorView();
    refreshQrOrderDropdown();
    renderCampusFiles();
    renderFeedbackHistory();

    syncVaultFromBackend();
    syncOrdersFromBackend();
    syncActivitiesFromBackend();
    syncCampusFilesFromBackend();
    syncFeedbackFromBackend();
}

async function section1Login(event) {
    if (event) event.preventDefault();
    const name = (el("Name")?.value || "").trim();
    const roll = (el("Roll")?.value || "").trim();
    const depart = (el("Depart")?.value || "").trim();
    if (!name || !roll || !depart) {
        alert("Please enter all your details.");
        return;
    }
    try {
        const res = await fetch(`${API_BASE_URL}/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ student_name: name, roll_number: roll, department: depart })
        });
        const payload = await res.json();
        if (!res.ok) throw new Error(payload?.detail || payload?.message || "Login failed.");
        const student = payload?.data || payload;
        const studentId = student?.student_id ?? student?.studentId;
        if (!Number.isInteger(Number(studentId)) || Number(studentId) <= 0) {
            throw new Error("The server did not return a valid student ID.");
        }
        const sessionData = {
            student_id: Number(studentId),
            student_name: student.student_name || name,
            roll_number: student.roll_number || roll,
            department: student.department || depart
        };
        sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(sessionData));
        applyStudentSession(sessionData, { showLoginSection: false, logActivity: true });
        showDashboard();
        window.scrollTo(0, 0);
    } catch (err) {
        console.error("Login error:", err);
        alert("Unable to login. Please check that the backend and MySQL database are running.\n\n" + err.message);
    }
}

function logoutUser() {
    if (!confirm("Do you really want to log out?\n\nClick OK to log out or Cancel to stay logged in.")) return;

    recordActivity("Student Logged Out", currentStudentName + " logged out of the dashboard.", "fa-solid fa-right-from-bracket");
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    sessionStorage.removeItem(ACTIVE_SECTION_KEY);
    currentStudentId = null;
    currentUserKey = "";
    lastActiveVaultFile = null;

    if (el("section2")) el("section2").style.display = "none";
    if (el("section1")) el("section1").style.display = "flex";
    closeSidebar();

    ["Name", "Roll", "Depart"].forEach(function (id) {
        if (el(id)) el(id).value = "";
    });
    window.scrollTo(0, 0);
}

/* ==========================================
   TEMPORARY VAULT & UPLOAD
========================================== */
function validateVaultFile(file) {
    if (!file) return "No file selected.";
    if (file.size > MAX_FILE_SIZE) return "File exceeds the 50 MB upload limit.";
    if (!ALLOWED_FILE_EXTENSIONS.includes(getFileExtension(file))) {
        return "This file type is not supported.";
    }
    return null;
}

async function syncVaultFromBackend() {
    if (!currentStudentId) return;
    try {
        const res = await fetch(`${API_BASE_URL}/vault/${currentStudentId}`);
        if (!res.ok) return;
        const payload = await res.json();
        const serverFiles = Array.isArray(payload?.data) ? payload.data : [];

        serverFiles.forEach(function (sf) {
            const idStr = String(sf.vault_id);
            const existing = vaultFiles.find(function (vf) {
                return String(vf.id) === idStr || (!vf.isBackendSynced && vf.name === sf.file_name);
            });
            const expMs = sf.expires_at ? new Date(sf.expires_at).getTime() : (Date.now() + VAULT_DURATION);
            const fileUrl = `${API_BASE_URL}/vault/file/${sf.vault_id}`;

            if (existing) {
                existing.id = idStr;
                existing.name = sf.file_name || existing.name;
                existing.size = sf.file_size ?? existing.size;
                existing.expiryTime = expMs;
                existing.isBackendSynced = true;
                if (!existing.file) existing.url = fileUrl;
            } else {
                vaultFiles.push({
                    id: idStr,
                    name: sf.file_name,
                    size: sf.file_size || 0,
                    file: null,
                    url: fileUrl,
                    expiryTime: expMs,
                    source: "Backend Vault",
                    detectedPages: null,
                    isBackendSynced: true
                });
            }
        });

        displayVaultFiles();
        refreshOrderVaultDropdown();
    } catch (_) {}
}

async function addFileToVault(file, source = "Direct Upload") {
    const errMsg = validateVaultFile(file);
    if (errMsg) {
        alert(file.name + ": " + errMsg);
        return false;
    }

    if (!currentStudentId) {
        const savedSessionRaw = sessionStorage.getItem(SESSION_STORAGE_KEY);
        if (savedSessionRaw) {
            try {
                const parsed = JSON.parse(savedSessionRaw);
                if (parsed?.student_id) applyStudentSession(parsed, { showLoginSection: false });
            } catch (_) {}
        }
    }

    let backendVaultId = null;
    let expiryTime = Date.now() + VAULT_DURATION;
    let fileName = file.name;
    let fileSize = file.size;

    if (currentStudentId) {
        try {
            const formData = new FormData();
            formData.append("student_id", currentStudentId);
            formData.append("file", file);

            const res = await fetch(`${API_BASE_URL}/vault/upload`, {
                method: "POST",
                body: formData
            });
            if (res.ok) {
                const data = await res.json();
                const uploaded = data?.data || {};
                backendVaultId = uploaded.vault_id ?? null;
                fileName = uploaded.file_name || file.name;
                fileSize = uploaded.file_size ?? file.size;
                const parsedExp = uploaded.expires_at ? new Date(uploaded.expires_at).getTime() : NaN;
                if (Number.isFinite(parsedExp) && parsedExp > Date.now()) {
                    expiryTime = parsedExp;
                }
            }
        } catch (err) {
            console.warn("Vault upload request skipped/offline, keeping local file active:", err);
        }
    }

    const fileEntry = {
        id: String(backendVaultId ?? generateFileId()),
        name: fileName,
        size: fileSize,
        file: file,
        url: URL.createObjectURL(file),
        expiryTime: expiryTime,
        source: source,
        detectedPages: null,
        isBackendSynced: Boolean(backendVaultId)
    };

    vaultFiles = vaultFiles.filter(function (f) { return f.id !== fileEntry.id; });
    vaultFiles.push(fileEntry);
    lastActiveVaultFile = fileEntry;

    recordActivity(
        "File Added to Temporary Vault",
        fileEntry.name + " was added to the Temporary File Vault.",
        "fa-solid fa-box-archive"
    );

    displayVaultFiles();
    refreshOrderVaultDropdown(fileEntry.id);
    return fileEntry;
}

function removeExpiredVaultFiles() {
    const now = Date.now();
    const active = [];
    const expired = [];

    vaultFiles.forEach(function (f) {
        if (f.expiryTime <= now) expired.push(f);
        else active.push(f);
    });

    if (lastActiveVaultFile && lastActiveVaultFile.expiryTime <= now) {
        lastActiveVaultFile = null;
    }

    if (!expired.length) return false;

    expired.forEach(function (f) {
        if (f.url && f.url.startsWith("blob:")) URL.revokeObjectURL(f.url);
        if (savedPdfToVaultId === f.id) savedPdfToVaultId = null;
        recordActivity("Temporary File Expired", f.name + " expired after 3 hours.", "fa-solid fa-hourglass-end");
    });

    vaultFiles = active;
    return true;
}

function displayVaultFiles() {
    removeExpiredVaultFiles();
    const list = el("vaultFileList");
    const count = el("vaultFileCount");
    if (!list || !count) return;

    const filesToShow = vaultFiles.length
        ? vaultFiles
        : (lastActiveVaultFile ? [lastActiveVaultFile] : []);

    const now = Date.now();
    count.textContent = filesToShow.length + (filesToShow.length === 1 ? " File" : " Files");

    if (!filesToShow.length) {
        list.innerHTML = `
            <div class="vault-empty">
                <i class="fa-solid fa-folder-open"></i>
                <p>No files uploaded yet.</p>
            </div>
        `;
        return;
    }

    list.innerHTML = "";
    filesToShow.forEach(function (file) {
        const card = document.createElement("div");
        card.className = "vault-file-card";
        card.dataset.fileId = String(file.id);

        const info = document.createElement("div");
        info.className = "vault-file-info";

        const h4 = document.createElement("h4");
        h4.textContent = file.name;

        const pSize = document.createElement("p");
        pSize.textContent = formatFileSize(file.size);

        const timer = document.createElement("span");
        timer.className = "vault-countdown live-expiry";
        timer.dataset.expiryTime = String(file.expiryTime);
        timer.innerHTML = `<span class="live-dot"></span> ${escapeHTML(formatLiveExpiryText(file.expiryTime, now))}`;

        info.append(h4, pSize, timer);

        const actions = document.createElement("div");
        actions.className = "vault-actions";

        const selectBtn = document.createElement("button");
        selectBtn.type = "button";
        selectBtn.className = "btn btn-sm btn-outline-primary";
        selectBtn.textContent = "Configure Print";
        selectBtn.addEventListener("click", function () {
            showFeature("liveOrderTrackingSection");
            refreshOrderVaultDropdown(file.id);
        });

        const dl = document.createElement("a");
        dl.href = file.url;
        dl.download = file.name;
        dl.target = "_blank";
        dl.rel = "noopener";
        dl.className = "vault-download";
        dl.innerHTML = '<i class="fa-solid fa-download"></i>';

        const del = document.createElement("button");
        del.type = "button";
        del.className = "vault-delete";
        del.innerHTML = '<i class="fa-solid fa-trash"></i>';
        del.addEventListener("click", function () { deleteVaultFile(file.id); });

        actions.append(selectBtn, dl, del);
        card.append(info, actions);
        list.appendChild(card);
    });
}

function updateLiveExpiryBadges() {
    const now = Date.now();
    document.querySelectorAll(".vault-countdown[data-expiry-time]").forEach(function (timerEl) {
        const exp = Number(timerEl.dataset.expiryTime || 0);
        if (!exp) return;
        timerEl.innerHTML = `<span class="live-dot"></span> ${escapeHTML(formatLiveExpiryText(exp, now))}`;
    });
}

async function deleteVaultFile(id) {
    const file = vaultFiles.find(function (f) { return f.id === id; })
        || (lastActiveVaultFile && lastActiveVaultFile.id === id ? lastActiveVaultFile : null);
    if (!file) return;

    if (currentStudentId && /^\d+$/.test(String(file.id))) {
        try {
            await fetch(`${API_BASE_URL}/vault/${encodeURIComponent(file.id)}?student_id=${encodeURIComponent(currentStudentId)}`, {
                method: "DELETE"
            });
        } catch (_) {}
    }

    if (file.url && file.url.startsWith("blob:")) URL.revokeObjectURL(file.url);
    vaultFiles = vaultFiles.filter(function (f) { return f.id !== id; });
    if (lastActiveVaultFile && lastActiveVaultFile.id === id) lastActiveVaultFile = null;
    if (savedPdfToVaultId === id) savedPdfToVaultId = null;

    recordActivity("Vault File Deleted", file.name + " was removed from Temporary Vault.", "fa-solid fa-trash");
    displayVaultFiles();
    refreshOrderVaultDropdown();
}

function startVaultTimer() {
    if (vaultTimer) clearInterval(vaultTimer);
    updateLiveExpiryBadges();
    vaultTimer = setInterval(function () {
        if (removeExpiredVaultFiles()) {
            displayVaultFiles();
            refreshOrderVaultDropdown();
        } else {
            updateLiveExpiryBadges();
        }
        renderCampusFiles();
    }, 1000);
}

/* ==========================================
   FRONTEND-ONLY PDF.JS PREVIEW & PAGE COUNT
========================================== */
function loadPdfLibrary() {
    if (window.pdfjsLib) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc =
            "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
        return Promise.resolve(window.pdfjsLib);
    }
    if (pdfLibraryPromise) return pdfLibraryPromise;

    pdfLibraryPromise = new Promise(function (resolve, reject) {
        const script = document.createElement("script");
        script.src = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
        script.onload = function () {
            if (!window.pdfjsLib) {
                pdfLibraryPromise = null;
                reject(new Error("PDF.js could not be initialized."));
                return;
            }
            window.pdfjsLib.GlobalWorkerOptions.workerSrc =
                "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
            resolve(window.pdfjsLib);
        };
        script.onerror = function () {
            pdfLibraryPromise = null;
            reject(new Error("Unable to load PDF.js from CDN."));
        };
        document.head.appendChild(script);
    });

    return pdfLibraryPromise;
}

async function resolveFileBuffer(fileEntry) {
    if (fileEntry.file && typeof fileEntry.file.arrayBuffer === "function") {
        return new Uint8Array(await fileEntry.file.arrayBuffer());
    }
    if (/^\d+$/.test(String(fileEntry.id))) {
        const resp = await fetch(`${API_BASE_URL}/vault/file/${encodeURIComponent(fileEntry.id)}`);
        if (resp.ok) {
            return new Uint8Array(await resp.arrayBuffer());
        }
    }
    return null;
}

function loadExternalLibrary(globalName, scriptUrl) {
    if (window[globalName]) return Promise.resolve(window[globalName]);
    return new Promise(function (resolve, reject) {
        const existing = document.querySelector(`script[data-document-library="${globalName}"]`);
        if (existing) {
            existing.addEventListener("load", () => window[globalName] ? resolve(window[globalName]) : reject(new Error(`${globalName} did not initialize.`)), { once: true });
            existing.addEventListener("error", () => reject(new Error(`Unable to load ${globalName}.`)), { once: true });
            return;
        }
        const script = document.createElement("script");
        script.src = scriptUrl;
        script.async = true;
        script.dataset.documentLibrary = globalName;
        script.onload = () => window[globalName] ? resolve(window[globalName]) : reject(new Error(`${globalName} did not initialize.`));
        script.onerror = () => reject(new Error(`Unable to load ${globalName} from CDN.`));
        document.head.appendChild(script);
    });
}

function safeDocumentHtml(html) {
    const parsed = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
    const allowed = new Set(["DIV", "P", "H1", "H2", "H3", "H4", "UL", "OL", "LI", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "BLOCKQUOTE", "STRONG", "EM", "B", "I", "U", "BR"]);
    parsed.body.querySelectorAll("*").forEach(function (node) {
        if (!allowed.has(node.tagName)) {
            node.replaceWith(...node.childNodes);
            return;
        }
        Array.from(node.attributes).forEach(attr => node.removeAttribute(attr.name));
    });
    return parsed.body.innerHTML;
}

async function renderDocxPreview(fileEntry, container) {
    const bytes = await resolveFileBuffer(fileEntry);
    if (!bytes) throw new Error("The document could not be loaded from the vault. Please upload it again.");
    const mammoth = await loadExternalLibrary("mammoth", "https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.8.0/mammoth.browser.min.js");
    const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const result = await mammoth.convertToHtml({ arrayBuffer });
    const html = safeDocumentHtml(result.value || "<p>No readable text was found in this document.</p>");
    container.innerHTML = `<article class="office-document-preview">${html}</article>`;
    const pages = Math.max(1, Math.ceil((container.textContent || "").length / 3000));
    setDetectedPages(pages);
}

async function renderPptxPreview(fileEntry, container) {
    const bytes = await resolveFileBuffer(fileEntry);
    if (!bytes) throw new Error("The presentation could not be loaded from the vault. Please upload it again.");
    const JSZip = await loadExternalLibrary("JSZip", "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js");
    const zip = await JSZip.loadAsync(bytes);
    const slideFiles = Object.keys(zip.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name)).sort((a, b) => Number(a.match(/slide(\d+)/)[1]) - Number(b.match(/slide(\d+)/)[1]));
    if (!slideFiles.length) throw new Error("No readable slides were found in this presentation.");
    container.innerHTML = "";
    for (let i = 0; i < slideFiles.length; i++) {
        const xml = await zip.files[slideFiles[i]].async("text");
        const doc = new DOMParser().parseFromString(xml, "application/xml");
        const texts = Array.from(doc.getElementsByTagName("a:t")).map(node => node.textContent.trim()).filter(Boolean);
        const slide = document.createElement("section");
        slide.className = "office-slide-preview";
        const heading = document.createElement("div");
        heading.className = "office-slide-number";
        heading.textContent = `Slide ${i + 1} of ${slideFiles.length}`;
        const body = document.createElement("div");
        body.className = "office-slide-content";
        if (texts.length) {
            texts.forEach(text => {
                const line = document.createElement("p");
                line.textContent = text;
                body.appendChild(line);
            });
        } else {
            body.textContent = "No text content on this slide.";
        }
        slide.append(heading, body);
        container.appendChild(slide);
    }
    setDetectedPages(slideFiles.length);
}

async function renderDocumentPreview(fileEntry, options = {}) {
    const { forceAllPages = false } = options;
    const previewSection = el("orderPdfPreviewSection");
    const fileNameLabel = el("orderPdfPreviewFileName");
    const container = el("orderPdfCanvasContainer");
    const workspace = document.querySelector(".live-order-workspace");
    const showAllBtn = el("showAllPreviewPagesBtn");

    if (!previewSection || !container) return;

    if (!fileEntry) {
        previewSection.style.display = "none";
        if (showAllBtn) showAllBtn.style.display = "none";
        container.innerHTML = '<div class="pdf-render-placeholder">Your uploaded PDF pages will appear here.</div>';
        if (workspace) workspace.classList.remove("has-order-preview");
        return;
    }

    previewSection.style.setProperty("display", "block", "important");
    if (workspace) workspace.classList.add("has-order-preview");
    if (fileNameLabel) fileNameLabel.textContent = fileEntry.name;

    const ext = getFileExtension(fileEntry);
    const localUrl = fileEntry.url || (fileEntry.file ? URL.createObjectURL(fileEntry.file) : "");
    if (localUrl) fileEntry.url = localUrl;

    if (["jpg", "jpeg", "png"].includes(ext) && localUrl) {
        if (showAllBtn) showAllBtn.style.display = "none";
        container.innerHTML = `
            <img src="${escapeHTML(localUrl)}" alt="${escapeHTML(fileEntry.name)}"
                 class="order-document-image-preview">
        `;
        setDetectedPages(1);
        return;
    }

    if (ext === "txt" && fileEntry.file) {
        if (showAllBtn) showAllBtn.style.display = "none";
        const text = await fileEntry.file.text().catch(function () { return ""; });
        container.innerHTML = `<pre class="order-document-text-preview">${escapeHTML(text)}</pre>`;
        setDetectedPages(estimateNonPdfPages(fileEntry.file));
        return;
    }

    if (ext === "docx") {
        if (showAllBtn) showAllBtn.style.display = "none";
        container.innerHTML = '<div class="pdf-render-placeholder">Reading Word document...</div>';
        try {
            await renderDocxPreview(fileEntry, container);
        } catch (err) {
            console.error("DOCX preview error:", err);
            container.innerHTML = `<div class="pdf-render-error">Unable to preview this Word document: ${escapeHTML(err.message || "Error")}</div>`;
        }
        return;
    }

    if (ext === "pptx") {
        if (showAllBtn) showAllBtn.style.display = "none";
        container.innerHTML = '<div class="pdf-render-placeholder">Reading presentation slides...</div>';
        try {
            await renderPptxPreview(fileEntry, container);
        } catch (err) {
            console.error("PPTX preview error:", err);
            container.innerHTML = `<div class="pdf-render-error">Unable to preview this presentation: ${escapeHTML(err.message || "Error")}</div>`;
        }
        return;
    }

    if (ext !== "pdf") {
        if (showAllBtn) showAllBtn.style.display = "none";
        const legacy = ["doc", "ppt"].includes(ext);
        container.innerHTML = `
            <div class="pdf-render-placeholder">
                <strong>${escapeHTML(fileEntry.name)}</strong><br>
                ${legacy ? "This older Office format (.doc/.ppt) cannot be rendered directly in the browser. Please save it as .docx/.pptx or PDF to preview it here." : "Preview is not supported for this file format."}
            </div>
        `;
        setDetectedPages(fileEntry.file ? estimateNonPdfPages(fileEntry.file) : 1);
        return;
    }

    container.innerHTML = '<div class="pdf-render-placeholder">Rendering PDF pages in browser...</div>';

    try {
        const bytes = await resolveFileBuffer(fileEntry);
        if (!bytes) {
            if (showAllBtn) showAllBtn.style.display = "none";
            container.innerHTML = `
                <div class="pdf-render-placeholder">
                    Choose or re-select <strong>${escapeHTML(fileEntry.name)}</strong> to render its pages in this browser.
                </div>
            `;
            setDetectedPages(fileEntry.detectedPages || 1);
            return;
        }

        const pdfjs = await loadPdfLibrary();
        const pdf = await pdfjs.getDocument({ data: bytes }).promise;
        fileEntry.detectedPages = pdf.numPages;

        const inputTotal = parseInt(el("orderPages")?.value || "", 10);
        const totalPages = (inputTotal && inputTotal >= pdf.numPages) ? inputTotal : pdf.numPages;
        if (el("orderPages")) el("orderPages").value = String(totalPages);
        if (el("detectedPageCount")) el("detectedPageCount").textContent = String(pdf.numPages);

        const rawSelection = (el("orderPageSelection")?.value || "All").trim();
        const isAllSelected = forceAllPages || !rawSelection || rawSelection.toLowerCase() === "all";
        const parsedSelection = isAllSelected ? null : parsePageSelection(rawSelection, totalPages);

        if (showAllBtn) {
            showAllBtn.style.display = (!isAllSelected && parsedSelection) ? "inline-flex" : "none";
        }

        if (!isAllSelected && !parsedSelection) {
            container.innerHTML = `
                <div class="pdf-render-error">
                    Invalid page selection "<strong>${escapeHTML(rawSelection)}</strong>" for a ${totalPages}-page PDF.
                </div>
            `;
            updatePageSelectionFeedback();
            computeCurrentEstimate();
            return;
        }

        const pagesToRender = isAllSelected
            ? Array.from({ length: Math.min(pdf.numPages, 15) }, function (_, i) { return i + 1; })
            : parsedSelection.slice(0, 15);

        container.innerHTML = "";

        for (const p of pagesToRender) {
            const page = await pdf.getPage(p);
            const viewport = page.getViewport({ scale: 1.15 });

            const wrap = document.createElement("div");
            wrap.className = "pdf-page-wrapper";

            const cap = document.createElement("span");
            cap.className = "pdf-page-label";
            cap.textContent = isAllSelected
                ? `Page ${p} of ${pdf.numPages}`
                : `Selected Page ${p} (of ${pdf.numPages})`;

            const canvas = document.createElement("canvas");
            canvas.className = "pdf-page-canvas";
            canvas.width = Math.floor(viewport.width);
            canvas.height = Math.floor(viewport.height);

            const ctx = canvas.getContext("2d");
            await page.render({ canvasContext: ctx, viewport: viewport }).promise;

            wrap.append(cap, canvas);
            container.appendChild(wrap);
        }

        const totalMatching = isAllSelected ? pdf.numPages : parsedSelection.length;
        if (totalMatching > pagesToRender.length) {
            const note = document.createElement("div");
            note.className = "pdf-page-label";
            note.textContent = `Showing first ${pagesToRender.length} of ${totalMatching} selected pages.`;
            container.appendChild(note);
        }

        updatePageSelectionFeedback();
        computeCurrentEstimate();
    } catch (err) {
        console.error("Frontend PDF preview error:", err);
        container.innerHTML = `
            <div class="pdf-render-error">
                Unable to render PDF preview: ${escapeHTML(err.message || "Error")}
            </div>
        `;
    }
}

function setDetectedPages(numPages) {
    const pages = Math.max(1, Number(numPages) || 1);
    if (el("orderPages")) el("orderPages").value = String(pages);
    if (el("detectedPageCount")) el("detectedPageCount").textContent = String(pages);
    updatePageSelectionFeedback();
    computeCurrentEstimate();
}

function updatePageSelectionFeedback() {
    const msgEl = el("pageSelectionMessage");
    if (!msgEl) return;
    const selected = getSelectedVaultFile();
    const total = getEffectiveTotalPages(selected);
    const raw = (el("orderPageSelection")?.value || "All").trim();
    const parsed = parsePageSelection(raw || "All", total);
    if (!parsed) {
        msgEl.className = "print-page-status error";
        msgEl.textContent = `Invalid page selection for a ${total}-page document.`;
        return;
    }
    msgEl.className = "print-page-status success";
    msgEl.textContent = `${parsed.length} printable page(s) selected (${raw || "All"}).`;
}

/* ==========================================
   FRONTEND QR CODE GENERATOR (SINGLE QR)
========================================== */
function loadQrLibrary() {
    if (window.QRCode) {
        return Promise.resolve(window.QRCode);
    }
    if (qrLibraryPromise) return qrLibraryPromise;

    const cdnUrls = [
        "https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js",
        "https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js",
        "https://cdn.jsdelivr.net/npm/qrcode@1.5.4/build/qrcode.min.js"
    ];

    qrLibraryPromise = new Promise(function (resolve, reject) {
        let index = 0;

        function tryNextCdn() {
            if (window.QRCode) {
                resolve(window.QRCode);
                return;
            }
            if (index >= cdnUrls.length) {
                qrLibraryPromise = null;
                reject(new Error("Unable to load QR library from CDN."));
                return;
            }

            const existing = document.querySelector(`script[src="${cdnUrls[index]}"]`);
            if (existing) {
                existing.addEventListener("load", function () {
                    if (window.QRCode) resolve(window.QRCode);
                    else tryNextCdn();
                }, { once: true });
                existing.addEventListener("error", tryNextCdn, { once: true });
                index++;
                return;
            }

            const script = document.createElement("script");
            script.src = cdnUrls[index++];
            script.async = true;
            script.onload = function () {
                if (window.QRCode) resolve(window.QRCode);
                else tryNextCdn();
            };
            script.onerror = tryNextCdn;
            document.head.appendChild(script);
        }

        tryNextCdn();
    });

    return qrLibraryPromise;
}

function getActiveQrOrder() {
    const userOrders = printingOrders.filter(isOrderOwnedByCurrentUser);
    if (!userOrders.length) return null;
    const selectVal = el("qrOrderSelect")?.value || selectedQrOrderId;
    return userOrders.find(function (o) {
        return String(o.id) === String(selectVal)
            || String(o.trackingId) === String(selectVal);
    }) || userOrders[0];
}

async function renderQrPassForOrder(order) {
    const qrBox = el("qrCodeContainer");
    if (!qrBox) return;

    // Always clear any previously rendered QR elements so only one QR exists
    qrBox.innerHTML = "";

    if (!order) {
        qrBox.innerHTML = '<div class="qr-placeholder"><i class="fa-solid fa-qrcode"></i><p>Your QR code will appear here</p></div>';
        if (el("qrPassCollectionCode")) el("qrPassCollectionCode").textContent = "—";
        if (el("qrPassTrackingId")) el("qrPassTrackingId").textContent = "No order selected";
        if (el("qrPassDocument")) el("qrPassDocument").textContent = "Place a printing order to generate a pass.";
        if (el("qrPassStudent")) el("qrPassStudent").textContent = "—";
        if (el("qrPassRoll")) el("qrPassRoll").textContent = "—";
        if (el("qrPassTotal")) el("qrPassTotal").textContent = "—";
        if (el("qrPassStatus")) el("qrPassStatus").textContent = "—";
        if (el("printQrPassButton")) el("printQrPassButton").disabled = true;
        if (el("downloadQrPassButton")) el("downloadQrPassButton").disabled = true;
        return;
    }

    const collectionCode = String(order.collectionCode || "");
    if (!/^\d{4}$/.test(collectionCode)) {
        qrBox.innerHTML = '<div class="qr-placeholder"><p>Server collection code is missing or invalid.</p></div>';
        if (el("printQrPassButton")) el("printQrPassButton").disabled = true;
        if (el("downloadQrPassButton")) el("downloadQrPassButton").disabled = true;
        return;
    }

    const trackingId = order.trackingId || "";
    const orderCode = order.orderCode || "";

    // Any phone camera or QR scanner opening this URL sees all printing details
    const qrPayload = `${API_BASE_URL}/qr/pass/${encodeURIComponent(collectionCode)}`;

    try {
        const QRCodeLib = await loadQrLibrary();
        qrBox.innerHTML = "";

        if (typeof QRCodeLib.toCanvas === "function") {
            const canvas = document.createElement("canvas");
            canvas.width = 300;
            canvas.height = 300;
            canvas.style.width = "300px";
            canvas.style.height = "300px";
            canvas.style.maxWidth = "100%";
            canvas.style.display = "block";
            qrBox.appendChild(canvas);
            await QRCodeLib.toCanvas(canvas, qrPayload, {
                width: 300,
                margin: 4,
                errorCorrectionLevel: "M"
            });
        } else if (typeof QRCodeLib === "function") {
            const holder = document.createElement("div");
            holder.style.width = "300px";
            holder.style.height = "300px";
            holder.style.maxWidth = "100%";
            qrBox.appendChild(holder);

            new QRCodeLib(holder, {
                text: qrPayload,
                width: 300,
                height: 300,
                colorDark: "#071a36",
                colorLight: "#ffffff",
                correctLevel: QRCodeLib.CorrectLevel ? QRCodeLib.CorrectLevel.M : 0
            });

            // qrcodejs often creates both a canvas and an img; keep only one visible element
            const canvases = holder.querySelectorAll("canvas");
            const imgs = holder.querySelectorAll("img");
            if (canvases.length > 0 && imgs.length > 0) {
                imgs.forEach(function (img) { img.remove(); });
            }
            holder.querySelectorAll("canvas, img").forEach(function (node) {
                node.style.display = "block";
                node.style.width = "300px";
                node.style.height = "300px";
                node.style.maxWidth = "100%";
            });
        } else {
            throw new Error("Unsupported QR library shape.");
        }
    } catch (err) {
        console.warn("QR library failed:", err);
        qrBox.innerHTML = `
            <div class="qr-fallback-box" style="padding:12px;border:2px solid #071a36;border-radius:10px;background:#fff;color:#071a36;text-align:center;">
                <i class="fa-solid fa-triangle-exclamation" style="font-size:28px;display:block;margin-bottom:6px;color:#b45309;"></i>
                <div style="font-weight:700;font-size:0.85rem;">QR generation failed. Please reload and try again.</div>
            </div>
        `;
        if (el("printQrPassButton")) el("printQrPassButton").disabled = true;
        if (el("downloadQrPassButton")) el("downloadQrPassButton").disabled = true;
        return;
    }

    if (el("qrPassCollectionCode")) el("qrPassCollectionCode").textContent = collectionCode;
    if (el("qrPassTrackingId")) {
        el("qrPassTrackingId").textContent = orderCode
            ? `${trackingId} (${orderCode})`
            : trackingId;
    }
    if (el("qrPassDocument")) {
        const pagesList = Array.isArray(order.selectedPages) && order.selectedPages.length
            ? order.selectedPages.join(", ")
            : `All (${order.pages})`;
        el("qrPassDocument").textContent =
            `${order.fileName} • ${order.printType} • ${order.printSides} • ${order.orientation} • ` +
            `${order.paperSize || "A4"} (${order.pagesPerSheet || 1}/sheet) • Pages: ${pagesList} • ` +
            `${order.copies} copy/copies • Margins: ${order.margins || "Default"} • Scale: ${formatScaleLabel(order)} • ` +
            `H&F: ${order.headersFooters ? "Yes" : "No"} • BG: ${order.backgroundGraphics ? "Yes" : "No"}` +
            (order.notes ? ` • Notes: ${order.notes}` : "");
    }
    if (el("qrPassStudent")) {
        el("qrPassStudent").textContent = `${order.studentName || currentStudentName} (${order.department || currentDepartment})`;
    }
    if (el("qrPassRoll")) el("qrPassRoll").textContent = order.rollNumber || currentRollNumber;
    if (el("qrPassTotal")) el("qrPassTotal").textContent = formatCurrency(order.totalCost);
    if (el("qrPassStatus")) el("qrPassStatus").textContent = order.status;
    if (el("printQrPassButton")) el("printQrPassButton").disabled = false;
    if (el("downloadQrPassButton")) el("downloadQrPassButton").disabled = false;
}

function downloadCurrentQrPass() {
    const order = getActiveQrOrder();
    if (!order) return;

    const qrContainer = el("qrCodeContainer");
    const canvas = qrContainer?.querySelector("canvas");
    const qrImg = qrContainer?.querySelector("img");
    const qrSource = canvas || qrImg;

    const lines = [
        "AUTOMATION FOR AMENITIES — COLLECTION PASS",
        "-----------------------------------------",
        `Order Code     : ${order.orderCode || "—"}`,
        `Tracking ID    : ${order.trackingId || "—"}`,
        `Collection Code: ${order.collectionCode || "—"}`,
        `Student Name   : ${order.studentName}`,
        `Roll Number    : ${order.rollNumber}`,
        `Department     : ${order.department}`,
        `Document Name  : ${order.fileName}`,
        `Print Type     : ${order.printType}`,
        `Print Sides    : ${order.printSides}`,
        `Orientation    : ${order.orientation}`,
        `Paper Size     : ${order.paperSize || "A4"}`,
        `Pages/Sheet    : ${order.pagesPerSheet || 1}`,
        `Margins        : ${order.margins || "Default"}`,
        `Scale          : ${formatScaleLabel(order)}`,
        `Headers/Footer : ${order.headersFooters ? "Yes" : "No"}`,
        `Backgrounds    : ${order.backgroundGraphics ? "Yes" : "No"}`,
        `Copies         : ${order.copies}`,
        `Selected Pages : ${(order.selectedPages || []).join(", ")}`,
        `Estimated Total: ${formatCurrency(order.totalCost)}`,
        `Status         : ${order.status}`
    ];

    if (qrSource) {
        const passCanvas = document.createElement("canvas");
        passCanvas.width = 540;
        passCanvas.height = 590;
        const ctx = passCanvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, passCanvas.width, passCanvas.height);

        ctx.fillStyle = "#071a36";
        ctx.fillRect(0, 0, passCanvas.width, 72);
        ctx.fillStyle = "#f5ce68";
        ctx.font = "bold 20px Roboto, sans-serif";
        ctx.fillText("AUTOMATION FOR AMENITIES — PASS", 24, 44);

        ctx.drawImage(qrSource, 175, 92, 190, 190);

        ctx.fillStyle = "#071a36";
        ctx.font = "bold 15px Roboto, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(`Collection Code: ${order.collectionCode || "—"}`, 270, 308);
        ctx.font = "14px Roboto, sans-serif";
        ctx.fillText(`Tracking ID: ${order.trackingId || "—"}  |  Order Code: ${order.orderCode || "—"}`, 270, 332);

        ctx.textAlign = "left";
        ctx.font = "14px Roboto, sans-serif";
        ctx.fillStyle = "#1e293b";
        const details = [
            `Student: ${order.studentName} (${order.rollNumber})`,
            `Document: ${order.fileName}`,
            `Print: ${order.printType} • ${order.printSides} • ${order.paperSize || "A4"}`,
            `Pages: ${(order.selectedPages || []).join(", ")} (${order.copies} copy/copies)`,
            `Estimated Total: ${formatCurrency(order.totalCost)}  |  Status: ${order.status}`
        ];
        details.forEach(function (txt, idx) {
            ctx.fillText(txt, 28, 375 + idx * 28);
        });

        const link = document.createElement("a");
        link.href = passCanvas.toDataURL("image/png");
        link.download = `${order.trackingId}-pass.png`;
        link.click();
        return;
    }

    const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${order.trackingId}-pass.txt`;
    link.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
}

/* ==========================================
   ORDER DROPDOWN, ESTIMATE & BACKEND /orders
========================================== */
function getSupportedVaultFiles() {
    removeExpiredVaultFiles();
    const pool = vaultFiles.length
        ? vaultFiles
        : (lastActiveVaultFile ? [lastActiveVaultFile] : []);
    return pool.filter(function (f) { return isSupportedOrderFile(f); });
}

function getSelectedVaultFile() {
    const select = el("orderVaultFile");
    const supported = getSupportedVaultFiles();
    if (!supported.length) return null;
    if (select && select.value) {
        const matched = supported.find(function (f) { return String(f.id) === String(select.value); });
        if (matched) return matched;
    }
    return lastActiveVaultFile || supported[0];
}

function refreshOrderVaultDropdown(preferredId = null) {
    const select = el("orderVaultFile");
    if (!select) return;

    const supported = getSupportedVaultFiles();
    const targetId = preferredId !== null && preferredId !== undefined
        ? String(preferredId)
        : (select.value || (lastActiveVaultFile ? String(lastActiveVaultFile.id) : ""));

    select.innerHTML = "";
    if (!supported.length) {
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = "No supported files available in Temporary File Vault";
        select.appendChild(opt);
        if (el("orderSelectedFileName")) el("orderSelectedFileName").textContent = "No document selected";
        if (el("orderVaultMessage")) el("orderVaultMessage").textContent = "Upload a supported file to your Temporary File Vault first.";
        if (el("detectedPageCount")) el("detectedPageCount").textContent = "--";
        renderDocumentPreview(null);
        latestEstimate = null;
        return;
    }

    const sorted = supported.slice().sort(function (a, b) {
        return (isPdfFile(a) ? 0 : 1) - (isPdfFile(b) ? 0 : 1);
    });

    sorted.forEach(function (f) {
        const opt = document.createElement("option");
        opt.value = String(f.id);
        opt.textContent = `${f.name} (${formatFileSize(f.size)})`;
        select.appendChild(opt);
    });

    const hasTarget = sorted.some(function (f) { return String(f.id) === String(targetId); });
    const firstPdf = sorted.find(function (f) { return isPdfFile(f); });
    select.value = hasTarget ? String(targetId) : String((firstPdf || sorted[0]).id);
    select.dispatchEvent(new Event("change", { bubbles: true }));
}

function computeCurrentEstimate() {
    const selectedFile = getSelectedVaultFile();
    if (!selectedFile) {
        latestEstimate = null;
        return null;
    }

    const printType = el("orderService")?.value || "Black & White";
    const copies = Math.max(1, parseInt(el("orderCopies")?.value || "1", 10) || 1);
    const totalPages = Math.max(
        getEffectiveTotalPages(selectedFile),
        parseInt(el("orderPages")?.value || selectedFile.detectedPages || estimateNonPdfPages(selectedFile.file), 10) || 1
    );
    const selectedPages = parsePageSelection(el("orderPageSelection")?.value || "All", totalPages) || [];
    const printablePages = selectedPages.length || totalPages;
    const printSides = el("orderSides")?.value || "Single-sided";
    const orientation = el("orderOrientation")?.value || "Portrait";
    const extra = getAdditionalPrintOptions();
    const rate = PRINT_RATES[printType] ?? 2;
    const totalCost = rate * printablePages * copies;

    latestEstimate = {
        fileId: selectedFile.id,
        fileName: selectedFile.name,
        totalPages: totalPages,
        selectedPages: selectedPages,
        printablePages: printablePages,
        printType: printType,
        printSides: printSides,
        orientation: orientation,
        paperSize: extra.paperSize,
        pagesPerSheet: extra.pagesPerSheet,
        margins: extra.margins,
        scale: extra.scale,
        scalePercent: extra.scalePercent,
        headersFooters: extra.headersFooters,
        backgroundGraphics: extra.backgroundGraphics,
        rate: rate,
        totalCost: totalCost
    };

    return latestEstimate;
}

function renderCostEstimatorView() {
    const summaryBox = el("latestCostSummary");
    const historyBox = el("costOrderHistory");
    const countBadge = el("costOrderCount");
    const continueBtn = el("continueToQrPassButton");

    const userOrders = printingOrders.filter(isOrderOwnedByCurrentUser);
    if (countBadge) countBadge.textContent = userOrders.length + (userOrders.length === 1 ? " Order" : " Orders");

    const est = computeCurrentEstimate() || (userOrders[0] ? {
        fileName: userOrders[0].fileName,
        totalPages: userOrders[0].pages,
        printablePages: (userOrders[0].selectedPages && userOrders[0].selectedPages.length) || userOrders[0].pages,
        printType: userOrders[0].printType,
        printSides: userOrders[0].printSides,
        orientation: userOrders[0].orientation,
        paperSize: userOrders[0].paperSize || "A4",
        pagesPerSheet: userOrders[0].pagesPerSheet || 1,
        margins: userOrders[0].margins || "Default",
        scale: userOrders[0].scale || "Default",
        scalePercent: userOrders[0].scalePercent || 100,
        headersFooters: Boolean(userOrders[0].headersFooters),
        backgroundGraphics: Boolean(userOrders[0].backgroundGraphics),
        copies: userOrders[0].copies,
        rate: PRINT_RATES[userOrders[0].printType] ?? 2,
        totalCost: userOrders[0].totalCost
    } : null);

    if (summaryBox) {
        if (!est) {
            summaryBox.innerHTML = `
                <div class="orders-empty">
                    <i class="fa-solid fa-calculator"></i>
                    <h3>Your order estimate will appear here</h3>
                    <p>Select a document and configure print options to view its cost breakdown.</p>
                </div>
            `;
        } else {
            summaryBox.innerHTML = `
                <div class="latest-cost-card">
                    <h2>Current Printing Cost Breakdown</h2>
                    <p class="cost-tracking-id">${escapeHTML(est.fileName)}</p>
                    <div class="latest-cost-grid">
                        <div class="latest-cost-item">
                            <small>PRINTING TYPE</small>
                            <strong>${escapeHTML(est.printType)} (${escapeHTML(formatCurrency(est.rate))}/page)</strong>
                        </div>
                        <div class="latest-cost-item">
                            <small>PRINTING SIDES &amp; LAYOUT</small>
                            <strong>${escapeHTML(est.printSides)} • ${escapeHTML(est.orientation)}</strong>
                        </div>
                        <div class="latest-cost-item">
                            <small>PAGES TO PRINT</small>
                            <strong>${est.printablePages} of ${est.totalPages} pages</strong>
                        </div>
                        <div class="latest-cost-item">
                            <small>COPIES</small>
                            <strong>${est.copies} ${est.copies === 1 ? "copy" : "copies"}</strong>
                        </div>
                        <div class="latest-cost-item">
                            <small>PAPER &amp; SHEET LAYOUT</small>
                            <strong>${escapeHTML(est.paperSize)} • ${est.pagesPerSheet} page(s)/sheet</strong>
                        </div>
                        <div class="latest-cost-item">
                            <small>MARGINS, SCALE &amp; OPTIONS</small>
                            <strong>${escapeHTML(est.margins)} • ${escapeHTML(formatScaleLabel(est))} • H&amp;F: ${est.headersFooters ? "Yes" : "No"} • BG: ${est.backgroundGraphics ? "Yes" : "No"}</strong>
                        </div>
                    </div>
                    <div class="latest-cost-total">
                        <span>Estimated Total</span>
                        <strong>${escapeHTML(formatCurrency(est.totalCost))}</strong>
                    </div>
                </div>
            `;
        }
    }

    if (continueBtn) {
        continueBtn.disabled = userOrders.length === 0;
    }

    if (historyBox) {
        if (!userOrders.length) {
            historyBox.innerHTML = `
                <div class="orders-empty">
                    <i class="fa-solid fa-calculator"></i>
                    <h3>No Cost History Yet</h3>
                    <p>Your printing order estimates will appear here after placing an order.</p>
                </div>
            `;
        } else {
            historyBox.innerHTML = userOrders.map(function (o) {
                return `
                    <div class="order-card">
                        <div class="order-card-top">
                            <div>
                                <h3>${escapeHTML(o.fileName)}</h3>
                                <span class="order-tracking-id">${escapeHTML(o.trackingId)} • ${escapeHTML(o.orderCode)}</span>
                            </div>
                            <span class="order-status-badge">${escapeHTML(formatCurrency(o.totalCost))}</span>
                        </div>
                        <div class="order-details-grid">
                            <div class="order-detail-item"><small>PRINT TYPE</small><strong>${escapeHTML(o.printType)}</strong></div>
                            <div class="order-detail-item"><small>SIDES &amp; PAPER</small><strong>${escapeHTML(o.printSides)} • ${escapeHTML(o.paperSize || "A4")}</strong></div>
                            <div class="order-detail-item"><small>PAGES</small><strong>${(o.selectedPages && o.selectedPages.length) || o.pages} of ${o.pages} (${o.pagesPerSheet || 1}/sheet)</strong></div>
                            <div class="order-detail-item"><small>COPIES &amp; SCALE</small><strong>${o.copies} • ${escapeHTML(formatScaleLabel(o))}</strong></div>
                        </div>
                    </div>
                `;
            }).join("");
        }
    }
}

function continueToQrPass() {
    showFeature("qrCollectionPassSection");
    refreshQrOrderDropdown();
}

async function submitOrderToBackend(event) {
    if (event) event.preventDefault();
    if (isPlacingOrder) return;
    if (!currentStudentId || !Number.isInteger(Number(currentStudentId))) {
        alert("Please login through the backend before placing an order.");
        return;
    }
    const selectedFile = getSelectedVaultFile();
    if (!selectedFile || !/^\d+$/.test(String(selectedFile.id))) {
        alert("Please upload and select a file that has been saved in the server vault.");
        return;
    }
    const printType = el("orderService")?.value || "";
    if (!PRINT_RATES[printType]) {
        alert("Please select a printing type (Black & White or Colour).");
        return;
    }
    const copies = Math.max(1, parseInt(el("orderCopies")?.value || "1", 10) || 1);
    const totalPages = Math.max(getEffectiveTotalPages(selectedFile), parseInt(el("orderPages")?.value || selectedFile.detectedPages || estimateNonPdfPages(selectedFile.file), 10) || 1);
    const selectedPages = parsePageSelection(el("orderPageSelection")?.value || "All", totalPages);
    if (!selectedPages) {
        alert("Please enter a valid page selection (e.g. All or 1, 3, 5-7).");
        return;
    }
    const extraOpts = getAdditionalPrintOptions();
    const payload = {
        student_id: Number(currentStudentId),
        vault_id: Number(selectedFile.id),
        print_type: printType,
        copies: copies,
        pages: totalPages,
        selected_pages: selectedPages,
        print_sides: el("orderSides")?.value || "Single-sided",
        orientation: el("orderOrientation")?.value || "Portrait",
        paper_size: extraOpts.paperSize,
        pages_per_sheet: extraOpts.pagesPerSheet,
        margins: extraOpts.margins,
        scale: extraOpts.scale,
        scale_percent: extraOpts.scalePercent,
        headers_footers: extraOpts.headersFooters,
        background_graphics: extraOpts.backgroundGraphics,
        notes: (el("orderNotes")?.value || "").trim()
    };
    isPlacingOrder = true;
    try {
        const res = await fetch(`${API_BASE_URL}/orders`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
        const response = await res.json();
        if (!res.ok || response?.success === false) {
            throw new Error(response?.detail?.message || response?.detail || response?.message || "The server could not place this order.");
        }
        const saved = response?.data;
        if (!saved) throw new Error("The server returned an empty order response.");
        const orderRecord = normalizeOrderPayload(saved, {
            fileName: selectedFile.name,
            studentName: currentStudentName,
            rollNumber: currentRollNumber,
            department: currentDepartment,
            ownerKey: currentUserKey
        });
        if (!/^\d+$/.test(String(orderRecord.id)) || !/^\d{6}$/.test(String(orderRecord.orderCode)) || !orderRecord.trackingId || !/^\d{4}$/.test(String(orderRecord.collectionCode))) {
            throw new Error("The server response is missing a valid order ID, six-digit order code, tracking ID, or four-digit collection code.");
        }
        orderRecord.studentName = saved.studentName || currentStudentName;
        orderRecord.rollNumber = saved.rollNumber || currentRollNumber;
        orderRecord.department = saved.department || currentDepartment;
        orderRecord.ownerKey = currentUserKey;
        const stored = upsertOrderRecord(orderRecord);
        selectedQrOrderId = String(stored.id);
        recordActivity("Printing Order Placed", `Order ${stored.trackingId} placed for ${stored.fileName}.`, "fa-solid fa-print");
        displayOrders();
        renderCostEstimatorView();
        refreshQrOrderDropdown();
        showFeature("qrCollectionPassSection");
        await renderQrPassForOrder(stored);
    } catch (err) {
        console.error("Order submission error:", err);
        alert("Unable to place printing order.\n\n" + err.message);
    } finally {
        isPlacingOrder = false;
    }
}

/* ==========================================
   LIVE ORDERS & QR COLLECTION PASS
========================================== */
async function syncOrdersFromBackend() {
    if (!currentStudentId) return;
    try {
        const res = await fetch(`${API_BASE_URL}/students/${currentStudentId}/orders`);
        if (!res.ok) return;
        const payload = await res.json();
        const items = Array.isArray(payload?.data) ? payload.data : [];
        items.forEach(function (raw) {
            upsertOrderRecord(normalizeOrderPayload(raw));
        });
        displayOrders();
        renderCostEstimatorView();
        refreshQrOrderDropdown();
    } catch (_) {}
}

async function lookupOrderByTrackingId(queryText) {
    const clean = String(queryText || "").trim();
    if (!clean) return null;

    const localMatch = printingOrders.find(function (o) {
        return o.trackingId.toLowerCase() === clean.toLowerCase()
            || o.orderCode.toLowerCase() === clean.toLowerCase()
            || (o.collectionCode && o.collectionCode.toLowerCase() === clean.toLowerCase());
    });

    try {
        const res = await fetch(`${API_BASE_URL}/orders/track/${encodeURIComponent(clean)}`);
        if (res.ok) {
            const payload = await res.json();
            if (payload?.data) {
                return upsertOrderRecord(normalizeOrderPayload(payload.data));
            }
        }
    } catch (_) {}

    return localMatch || null;
}

function renderOrderTimeline(currentStatus) {
    const normalizedStatus = currentStatus === "Collected" ? "Completed" : currentStatus;
    const activeIndex = Math.max(0, ORDER_STATUSES.indexOf(normalizedStatus));

    return `
        <div class="order-timeline">
            ${ORDER_STATUSES.map(function (step, idx) {
                const cls = idx < activeIndex
                    ? "timeline-step completed"
                    : (idx === activeIndex ? "timeline-step current" : "timeline-step");
                const icon = idx <= activeIndex ? "fa-solid fa-check" : "fa-solid fa-circle";
                return `
                    <div class="${cls}">
                        <div class="timeline-circle"><i class="${icon}"></i></div>
                        <strong>${escapeHTML(step)}</strong>
                        <small>${idx < activeIndex ? "Done" : (idx === activeIndex ? "Current" : "Pending")}</small>
                    </div>
                `;
            }).join("")}
        </div>
    `;
}

function displayOrders() {
    const list = el("ordersList");
    const count = el("orderCount");
    const userOrders = printingOrders.filter(isOrderOwnedByCurrentUser);
    if (count) count.textContent = userOrders.length + (userOrders.length === 1 ? " Order" : " Orders");
    if (!list) return;

    const trackedId = (el("qrTrackingIdInput")?.value || "").trim().toLowerCase();
    const matches = trackedId
        ? userOrders.filter(function (o) {
            return String(o.trackingId).toLowerCase() === trackedId
                || String(o.orderCode).toLowerCase() === trackedId
                || (o.collectionCode && String(o.collectionCode).toLowerCase() === trackedId);
        })
        : [];

    if (!matches.length) {
        list.innerHTML = `
            <div class="orders-empty">
                <i class="fa-solid fa-lock"></i>
                <h3>Your Requests Are Private</h3>
                <p>Enter your tracking ID on the QR Collection Pass tab and select Track Order to view the matching printing order.</p>
            </div>
        `;
        return;
    }

    list.innerHTML = matches.map(function (o) {
        const badgeClass = (o.status === "Completed" || o.status === "Collected")
            ? "order-status-badge completed"
            : (o.status === "Ready for Collection" ? "order-status-badge ready" : "order-status-badge");
        const pagesText = Array.isArray(o.selectedPages) && o.selectedPages.length
            ? `${o.selectedPages.join(", ")} (${o.selectedPages.length} of ${o.pages})`
            : `${o.pages} page(s)`;

        return `
            <div class="order-card">
                <div class="order-card-top">
                    <div>
                        <h3>${escapeHTML(o.fileName)}</h3>
                        <span class="order-tracking-id">Tracking ID: ${escapeHTML(o.trackingId)} • Order Code: ${escapeHTML(o.orderCode)} • Collection: ${escapeHTML(o.collectionCode)}</span>
                    </div>
                    <span class="${badgeClass}">${escapeHTML(o.status)}</span>
                </div>
                <div class="order-details-grid">
                    <div class="order-detail-item"><small>PRINTING TYPE</small><strong>${escapeHTML(o.printType)}</strong></div>
                    <div class="order-detail-item"><small>SIDES &amp; LAYOUT</small><strong>${escapeHTML(o.printSides)} • ${escapeHTML(o.orientation)}</strong></div>
                    <div class="order-detail-item"><small>PAGES &amp; COPIES</small><strong>${escapeHTML(pagesText)} • ${o.copies} copy/copies</strong></div>
                    <div class="order-detail-item order-cost-highlight"><small>ESTIMATED COST</small><strong>${escapeHTML(formatCurrency(o.totalCost))}</strong></div>
                    <div class="order-detail-item"><small>PAPER &amp; PER SHEET</small><strong>${escapeHTML(o.paperSize || "A4")} • ${o.pagesPerSheet || 1}/sheet</strong></div>
                    <div class="order-detail-item"><small>MARGINS &amp; SCALE</small><strong>${escapeHTML(o.margins || "Default")} • ${escapeHTML(formatScaleLabel(o))}</strong></div>
                    <div class="order-detail-item full-width"><small>EXTRA OPTIONS</small><strong>Headers/Footers: ${o.headersFooters ? "Enabled" : "Disabled"} • Background Graphics: ${o.backgroundGraphics ? "Enabled" : "Disabled"}</strong></div>
                </div>
                ${o.notes ? `<div class="order-notes"><strong>Instructions:</strong> ${escapeHTML(o.notes)}</div>` : ""}
                <div class="order-progress-heading">
                    <strong>Order Progress</strong>
                    <span>${escapeHTML(o.status)}</span>
                </div>
                ${renderOrderTimeline(o.status)}
                <div class="order-card-footer">
                    <small>Placed on ${escapeHTML(formatDateTime(o.createdAt))}</small>
                </div>
            </div>
        `;
    }).join("");
}

function refreshQrOrderDropdown() {
    const select = el("qrOrderSelect");
    if (!select) return;

    const userOrders = printingOrders.filter(isOrderOwnedByCurrentUser);
    select.innerHTML = "";

    if (!userOrders.length) {
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = "No orders available yet";
        select.appendChild(opt);
        renderQrPassForOrder(null);
        return;
    }

    userOrders.forEach(function (o) {
        const opt = document.createElement("option");
        opt.value = String(o.id);
        opt.textContent = `${o.trackingId} — ${o.fileName}`;
        select.appendChild(opt);
    });

    const chosen = userOrders.find(function (o) { return String(o.id) === String(selectedQrOrderId); }) || userOrders[0];
    selectedQrOrderId = String(chosen.id);
    select.value = selectedQrOrderId;
    renderQrPassForOrder(chosen);
}

/* ==========================================
   CAMPUS FILE SHARING
========================================== */
function normalizeCampusFile(raw) {
    const uploadedMs = raw.uploaded_at ? new Date(raw.uploaded_at).getTime() : Date.now();
    const expiryTime = raw.expiryTime || (uploadedMs + CAMPUS_DURATION);
    const idStr = String(raw.campus_file_id ?? raw.id ?? generateFileId());
    return {
        id: idStr,
        name: raw.file_name || raw.name || "Shared File",
        title: raw.title || raw.file_name || "Shared File",
        subject: raw.subject || "General",
        description: raw.description || "",
        size: Number(raw.file_size ?? raw.size ?? 0),
        file: raw.file || null,
        url: raw.url || (/^\d+$/.test(idStr) ? `${API_BASE_URL}/campus-files/${encodeURIComponent(idStr)}/download` : ""),
        expiryTime: expiryTime
    };
}

async function syncCampusFilesFromBackend() {
    try {
        const res = await fetch(`${API_BASE_URL}/campus-files`);
        if (!res.ok) return;
        const payload = await res.json();
        const list = Array.isArray(payload?.data) ? payload.data : [];
        const localByFile = new Map(campusSharedFiles.map(function (cf) { return [cf.name, cf]; }));

        campusSharedFiles = list.map(function (item) {
            const norm = normalizeCampusFile(item);
            const prev = localByFile.get(norm.name);
            if (prev && prev.file) {
                norm.file = prev.file;
                if (prev.url && prev.url.startsWith("blob:")) norm.url = prev.url;
            }
            return norm;
        });
        renderCampusFiles();
    } catch (_) {}
}

async function handleCampusShareSubmit(event) {
    event.preventDefault();
    const fileInput = el("campusFileInput");
    const file = fileInput?.files?.[0];
    if (!file) {
        alert("Please choose a file to share.");
        return;
    }

    const errMsg = validateVaultFile(file);
    if (errMsg) {
        alert(file.name + ": " + errMsg);
        return;
    }

    const title = (el("campusFileTitle")?.value || "").trim() || file.name;
    const subject = el("campusFileSubject")?.value || "General";
    const description = (el("campusFileDescription")?.value || "").trim();

    let saved = null;
    if (currentStudentId) {
        try {
            const formData = new FormData();
            formData.append("student_id", currentStudentId);
            formData.append("title", title);
            formData.append("subject", subject);
            formData.append("description", description);
            formData.append("file", file);

            const res = await fetch(`${API_BASE_URL}/campus-files/upload`, {
                method: "POST",
                body: formData
            });
            if (res.ok) {
                const payload = await res.json();
                saved = payload?.data || null;
            }
        } catch (err) {
            console.warn("Campus upload offline, keeping local copy:", err);
        }
    }

    const entry = normalizeCampusFile(Object.assign({}, saved || {}, {
        id: saved?.campus_file_id ?? generateFileId(),
        file_name: saved?.file_name || file.name,
        title: saved?.title || title,
        subject: saved?.subject || subject,
        description: description,
        file_size: saved?.file_size ?? file.size,
        file: file,
        url: URL.createObjectURL(file),
        expiryTime: Date.now() + CAMPUS_DURATION
    }));

    campusSharedFiles.unshift(entry);
    recordActivity("File Shared to Campus Library", `${entry.title} (${entry.subject}) was shared.`, "fa-solid fa-share-nodes");
    if (el("campusShareForm")) el("campusShareForm").reset();
    renderCampusFiles();
}

async function useSharedFileInPrintOrder(campusFileId) {
    const shared = campusSharedFiles.find(function (f) { return String(f.id) === String(campusFileId); });
    if (!shared) return;

    if (shared.file) {
        const vaultEntry = await addFileToVault(shared.file, "Campus File Sharing");
        if (vaultEntry) {
            showFeature("liveOrderTrackingSection");
            refreshOrderVaultDropdown(vaultEntry.id);
        }
        return;
    }

    if (shared.url) {
        try {
            const resp = await fetch(shared.url);
            if (resp.ok) {
                const blob = await resp.blob();
                const reconstructed = new File([blob], shared.name, { type: blob.type || "application/octet-stream" });
                const vaultEntry = await addFileToVault(reconstructed, "Campus File Sharing");
                if (vaultEntry) {
                    showFeature("liveOrderTrackingSection");
                    refreshOrderVaultDropdown(vaultEntry.id);
                }
                return;
            }
        } catch (_) {}
    }

    const fallbackVault = {
        id: shared.id,
        name: shared.name,
        size: shared.size,
        file: null,
        url: shared.url,
        expiryTime: shared.expiryTime || (Date.now() + VAULT_DURATION),
        source: "Campus File Sharing",
        detectedPages: null
    };
    vaultFiles = vaultFiles.filter(function (f) { return f.id !== fallbackVault.id; });
    vaultFiles.push(fallbackVault);
    lastActiveVaultFile = fallbackVault;
    displayVaultFiles();
    showFeature("liveOrderTrackingSection");
    refreshOrderVaultDropdown(fallbackVault.id);
}

function renderCampusFiles() {
    const container = el("campusSharedFilesList");
    if (!container) return;

    const now = Date.now();
    campusSharedFiles = campusSharedFiles.filter(function (f) { return f.expiryTime > now; });

    if (!campusSharedFiles.length) {
        container.innerHTML = `
            <div class="orders-empty">
                <i class="fa-solid fa-folder-open"></i>
                <h3>No Shared Files Yet</h3>
                <p>Shared campus materials will appear here.</p>
            </div>
        `;
        return;
    }

    container.innerHTML = campusSharedFiles.map(function (f) {
        const rem = formatRemainingTime(f.expiryTime - now);
        return `
            <div class="campus-file-item">
                <div class="campus-file-icon"><i class="fa-solid fa-file-lines"></i></div>
                <div class="campus-file-info">
                    <h3>${escapeHTML(f.title)}</h3>
                    <p>${escapeHTML(f.name)} • ${escapeHTML(f.subject)} • ${escapeHTML(formatFileSize(f.size))}</p>
                    ${f.description ? `<small>${escapeHTML(f.description)}</small>` : ""}
                    <small class="campus-expiry">Expires in ${escapeHTML(rem)}</small>
                </div>
                <div class="campus-file-actions">
                    ${f.url ? `<a href="${escapeHTML(f.url)}" download="${escapeHTML(f.name)}" target="_blank" rel="noopener" class="vault-download"><i class="fa-solid fa-download"></i></a>` : ""}
                    <button type="button" class="campus-place-order-btn" onclick="useSharedFileInPrintOrder('${escapeHTML(f.id)}')">
                        <i class="fa-solid fa-print"></i> Print File
                    </button>
                </div>
            </div>
        `;
    }).join("");
}

/* ==========================================
   FEEDBACK SUBMISSION & HISTORY
========================================== */
async function syncFeedbackFromBackend() {
    if (!currentStudentId) return;
    try {
        const res = await fetch(`${API_BASE_URL}/students/${currentStudentId}/feedback`);
        if (!res.ok) return;
        const payload = await res.json();
        const items = Array.isArray(payload?.data) ? payload.data : [];
        if (!items.length) return;
        feedbackEntries = items.map(function (item) {
            return {
                id: String(item.feedback_id ?? generateFileId()),
                category: item.category || "General",
                rating: Number(item.rating ?? 5),
                message: item.message || "",
                createdAt: item.created_at || new Date().toISOString()
            };
        });
        renderFeedbackHistory();
    } catch (_) {}
}

function renderFeedbackHistory() {
    const list = el("feedbackHistoryList");
    if (!list) return;
    if (!feedbackEntries.length) {
        list.innerHTML = `
            <div class="orders-empty">
                <i class="fa-solid fa-comment-dots"></i>
                <h3>No Feedback Submitted Yet</h3>
                <p>Submitted feedback entries will appear here.</p>
            </div>
        `;
        return;
    }

    list.innerHTML = feedbackEntries.map(function (entry) {
        return `
            <div class="feedback-entry">
                <div class="feedback-entry-top">
                    <strong>${escapeHTML(entry.category)} (${escapeHTML(String(entry.rating))}/5)</strong>
                    <small>${escapeHTML(formatDateTime(entry.createdAt))}</small>
                </div>
                <p>${escapeHTML(entry.message)}</p>
            </div>
        `;
    }).join("");
}

async function handleFeedbackSubmit(event) {
    event.preventDefault();
    const category = el("feedbackCategory")?.value || "Printing Service";
    const rating = parseInt(el("feedbackRating")?.value || "5", 10) || 5;
    const message = (el("feedbackMessage")?.value || "").trim();
    if (!message) return;

    let saved = null;
    if (currentStudentId) {
        try {
            const res = await fetch(`${API_BASE_URL}/feedback`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    student_id: currentStudentId,
                    category: category,
                    rating: rating,
                    message: message
                })
            });
            if (res.ok) {
                const payload = await res.json();
                saved = payload?.data || null;
            }
        } catch (_) {}
    }

    feedbackEntries.unshift({
        id: String(saved?.feedback_id ?? generateFileId()),
        category: saved?.category || category,
        rating: saved?.rating ?? rating,
        message: saved?.message || message,
        createdAt: saved?.created_at || new Date().toISOString()
    });

    recordActivity("Feedback Submitted", `Feedback about ${category} (${rating}/5) was submitted.`, "fa-solid fa-comment-dots");
    if (el("feedbackForm")) el("feedbackForm").reset();
    if (el("feedbackStatus")) el("feedbackStatus").textContent = "Thank you! Your feedback has been recorded.";
    renderFeedbackHistory();
}

/* ==========================================
   INITIALIZATION
========================================== */
document.addEventListener("DOMContentLoaded", function () {
    const vaultInputEl = el("vaultFileInput");
    if (vaultInputEl) {
        vaultInputEl.addEventListener("change", async function (event) {
            const files = Array.from(event.target.files || []);
            if (!files.length) return;

            let lastUploaded = null;
            for (const f of files) {
                const uploaded = await addFileToVault(f, "Direct Upload");
                if (uploaded) lastUploaded = uploaded;
            }
            if (lastUploaded) {
                showFeature("liveOrderTrackingSection");
                refreshOrderVaultDropdown(lastUploaded.id);
            }
            event.target.value = "";
        });
    }

    const orderSelectEl = el("orderVaultFile");
    if (orderSelectEl) {
        orderSelectEl.addEventListener("change", async function () {
            const selected = getSelectedVaultFile();
            if (!selected) {
                if (el("orderSelectedFileName")) el("orderSelectedFileName").textContent = "No document selected";
                if (el("detectedPageCount")) el("detectedPageCount").textContent = "--";
                renderDocumentPreview(null);
                return;
            }
            if (el("orderSelectedFileName")) el("orderSelectedFileName").textContent = selected.name;
            if (el("orderVaultMessage")) el("orderVaultMessage").textContent = "";
            await renderDocumentPreview(selected);
        });
    }

    [
        "orderService",
        "orderCopies",
        "orderSides",
        "orderOrientation",
        "orderPaperSize",
        "orderPagesPerSheet",
        "orderMargins",
        "orderScale",
        "orderScalePercent",
        "orderHeadersFooters",
        "orderBackgroundGraphics"
    ].forEach(function (id) {
        const input = el(id);
        if (input) {
            input.addEventListener("input", renderCostEstimatorView);
            input.addEventListener("change", renderCostEstimatorView);
        }
    });

    el("orderScale")?.addEventListener("change", toggleCustomScaleInput);
    toggleCustomScaleInput();

    const pageSelEl = el("orderPageSelection");
    if (pageSelEl) {
        const onPageSelectionChange = async function () {
            updatePageSelectionFeedback();
            renderCostEstimatorView();
            const selected = getSelectedVaultFile();
            if (selected) {
                await renderDocumentPreview(selected);
            }
        };
        pageSelEl.addEventListener("input", onPageSelectionChange);
        pageSelEl.addEventListener("change", onPageSelectionChange);
    }

    const showAllBtnEl = el("showAllPreviewPagesBtn");
    if (showAllBtnEl) {
        showAllBtnEl.addEventListener("click", async function () {
            if (el("orderPageSelection")) {
                el("orderPageSelection").value = "All";
            }
            const selected = getSelectedVaultFile();
            if (selected) {
                await renderDocumentPreview(selected, { forceAllPages: true });
            }
        });
    }

    const orderFormEl = el("orderForm");
    if (orderFormEl) {
        orderFormEl.addEventListener("submit", submitOrderToBackend);
    }

    const qrSelectEl = el("qrOrderSelect");
    if (qrSelectEl) {
        qrSelectEl.addEventListener("change", async function (event) {
            selectedQrOrderId = event.target.value;
            const found = getActiveQrOrder();
            await renderQrPassForOrder(found || null);
        });
    }

    const trackBtn = el("qrTrackOrderButton");
    if (trackBtn) {
        trackBtn.addEventListener("click", async function () {
            const code = (el("qrTrackingIdInput")?.value || "").trim();
            if (!code) {
                if (el("qrTrackMessage")) el("qrTrackMessage").textContent = "Enter a tracking ID or order code first.";
                return;
            }
            const found = await lookupOrderByTrackingId(code);
            if (!found) {
                if (el("qrTrackMessage")) el("qrTrackMessage").textContent = "No matching order found for that tracking ID.";
                return;
            }
            if (el("qrTrackMessage")) el("qrTrackMessage").textContent = "Showing matching order in Live Order.";
            showFeature("liveOrderSection");
            displayOrders();
        });
    }

    const printPassBtn = el("printQrPassButton");
    if (printPassBtn) {
        printPassBtn.addEventListener("click", function () { window.print(); });
    }

    const downloadPassBtn = el("downloadQrPassButton");
    if (downloadPassBtn) {
        downloadPassBtn.addEventListener("click", downloadCurrentQrPass);
    }

    const campusFormEl = el("campusShareForm");
    if (campusFormEl) {
        campusFormEl.addEventListener("submit", handleCampusShareSubmit);
    }

    const feedbackFormEl = el("feedbackForm");
    if (feedbackFormEl) {
        feedbackFormEl.addEventListener("submit", handleFeedbackSubmit);
    }

    startVaultTimer();
    updateThemeButton();
    updatePageSelectionFeedback();

    const savedSessionRaw = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (savedSessionRaw) {
        try {
            const saved = JSON.parse(savedSessionRaw);
            if (saved && saved.student_id) {
                applyStudentSession(saved, { showLoginSection: false, logActivity: false });
                const savedSection = sessionStorage.getItem(ACTIVE_SECTION_KEY);
                if (savedSection && savedSection !== "resultSection") showFeature(savedSection);
                else showDashboard();
                return;
            }
        } catch (err) {
            console.warn("Invalid saved session:", err);
        }
    }

    if (el("section1")) el("section1").style.display = "flex";
    if (el("section2")) el("section2").style.display = "none";
});

window.showFeature = showFeature;
window.showDashboard = showDashboard;
window.toggleSidebar = toggleSidebar;
window.closeSidebar = closeSidebar;
window.toggleTheme = toggleTheme;
window.section1Login = section1Login;
window.logoutUser = logoutUser;
window.addFileToVault = addFileToVault;
window.deleteVaultFile = deleteVaultFile;
window.renderDocumentPreview = renderDocumentPreview;
window.generateUniqueOrderCode = generateUniqueOrderCode;
window.submitOrderToBackend = submitOrderToBackend;
window.continueToQrPass = continueToQrPass;
window.useSharedFileInPrintOrder = useSharedFileInPrintOrder;
