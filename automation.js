function showFeature(sectionId) {
    const dashboardHome = document.getElementById("resultSection");

    if (dashboardHome) {
        dashboardHome.style.display = "none";
    }

    document.querySelectorAll(".feature-section").forEach(function(section) {
        section.style.display = "none";
    });

    const selectedSection = document.getElementById(sectionId);

    if (selectedSection) {
        selectedSection.style.display = "block";
        selectedSection.scrollIntoView({
            behavior: "smooth",
            block: "start"
        });
    } else {
        console.error("Dashboard section not found:", sectionId);
    }
}

function showDashboard() {
    document.querySelectorAll(".feature-section").forEach(function(section) {
        section.style.display = "none";
    });

    const dashboardHome = document.getElementById("resultSection");

    if (dashboardHome) {
        dashboardHome.style.display = "block";
    }

    window.scrollTo({
        top: 0,
        behavior: "smooth"
    });
}


/* Parse page selections such as "1, 3, 5-7" or "All". */
function parsePageSelection(selection, totalPages) {
    const total = Number(totalPages);
    if (!Number.isInteger(total) || total < 1 || total > 10000) return null;
    const raw = String(selection || "All").trim();
    if (!raw || /^all$/i.test(raw)) {
        return Array.from({
            length: total
        }, (_, index) => index + 1);
    }
    const pages = new Set();
    const tokens = raw.split(',').map(token => token.trim()).filter(Boolean);
    if (!tokens.length) return null;
    for (const token of tokens) {
        const range = token.match(/^(\d+)\s*-\s*(\d+)$/);
        if (range) {
            const first = Number(range[1]);
            const last = Number(range[2]);
            if (first < 1 || last < first || last > total) return null;
            for (let page = first; page <= last; page++) pages.add(page);
            continue;
        }
        if (!/^\d+$/.test(token)) return null;
        const page = Number(token);
        if (page < 1 || page > total) return null;
        pages.add(page);
    }
    return Array.from(pages).sort((a, b) => a - b);
}

const VAULT_DURATION = 3 * 60 * 60 * 1000;
const MAX_FILE_SIZE = 50 * 1024 * 1024;
const MAX_ACTIVITY_RECORDS = 100;

const PRINT_RATES = {
    blackWhite: 2,
    colour: 10,
    chartTaping: 20,
    stapling: 0
};

const ALLOWED_FILE_EXTENSIONS = [
    "pdf", "doc", "docx", "ppt", "pptx",
    "txt", "jpg", "jpeg", "png"
];

const ORDER_STATUSES = [
    "Order Placed",
    "Order Confirmed",
    "Processing",
    "Ready for Collection",
    "Completed"
];

const ORDER_STATUS_ICONS = [
    "fa-solid fa-file-circle-plus",
    "fa-solid fa-circle-check",
    "fa-solid fa-print",
    "fa-solid fa-box-open",
    "fa-solid fa-flag-checkered"
];

let vaultFiles = [];
let currentPdfURL = null;
let currentPdfFile = null;
let vaultTimer = null;

let activityHistory = [];

let printingOrders = [];
let activeOrderSearch = "";
let currentUserKey = "";

let savedPdfToVaultId = null;

let pdfLibraryPromise = null;
let pageCountRequest = 0;
let latestEstimate = null;

let isPlacingOrder = false;
let campusSharedFiles = [];
let selectedQrOrderId = "";
let campusExpiryTimer = null;

function createUserKey(rollNumber, department) {
    return [rollNumber, department]
        .map(function(value) {
            return String(value || "").trim().toUpperCase();
        })
        .join("::");
}

function isOrderOwnedByCurrentUser(order) {
    if (!order || !currentUserKey) return false;

    if (order.ownerKey) {
        return order.ownerKey === currentUserKey;
    }

    // Backward compatibility for orders created before ownerKey was added.
    return createUserKey(order.rollNumber, order.department) === currentUserKey;
}

function generateFileId() {

    if (window.crypto && crypto.randomUUID) {
        return crypto.randomUUID();
    }

    return Date.now().toString(36) +
        Math.random().toString(36).substring(2);
}

function generateCollectionCode() {

    const characters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let value = "";

    for (let index = 0; index < 8; index++) {
        value += characters.charAt(
            Math.floor(Math.random() * characters.length)
        );
    }

    return "AFA-" + value.slice(0, 4) + "-" + value.slice(4);
}

function generateUniqueCollectionCode() {

    let code;

    do {
        code = generateCollectionCode();
    } while (printingOrders.some(function(order) {
            return order.collectionCode === code;
        }));

    return code;
}

function formatFileSize(bytes) {

    if (bytes < 1024) {
        return bytes + " B";
    }

    if (bytes < 1024 * 1024) {
        return (bytes / 1024).toFixed(1) + " KB";
    }

    return (bytes / (1024 * 1024)).toFixed(2) + " MB";
}

function formatRemainingTime(milliseconds) {

    const safeTime = Math.max(0, milliseconds);

    const hours = Math.floor(safeTime / 3600000);
    const minutes = Math.floor((safeTime % 3600000) / 60000);
    const seconds = Math.floor((safeTime % 60000) / 1000);

    return (
        String(hours).padStart(2, "0") + ":" +
        String(minutes).padStart(2, "0") + ":" +
        String(seconds).padStart(2, "0")
    );
}

function formatActivityDate(date) {

    return new Date(date).toLocaleString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true
    });
}

function formatOrderDate(date) {

    return new Date(date).toLocaleString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true
    });
}

function formatCurrency(amount) {

    return "₹" + Number(amount || 0).toFixed(2);
}

function escapeHTML(value) {

    return String(value).replace(/[&<>"']/g, function(character) {

        const entities = {
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        };

        return entities[character];
    });
}

function isPdfFile(file) {

    return Boolean(
        file &&
        file.name &&
        file.name.toLowerCase().endsWith(".pdf")
    );
}

function isSupportedOrderFile(file) {
    if (!file || !file.name) return false;
    const extension = file.name.split(".").pop().toLowerCase();
    return ALLOWED_FILE_EXTENSIONS.includes(extension);
}

function recordActivity(title, description, icon) {

    const activity = {
        id: generateFileId(),
        title: title,
        description: description,
        icon: icon,
        timestamp: new Date()
    };

    activityHistory.unshift(activity);

    if (activityHistory.length > MAX_ACTIVITY_RECORDS) {

        activityHistory = activityHistory.slice(
            0,
            MAX_ACTIVITY_RECORDS
        );
    }

    displayRecentActivities();
}

function displayRecentActivities() {

    const activityList =
        document.getElementById("recentActivityList");

    const activityCount =
        document.getElementById("activityCount");

    if (!activityList || !activityCount) return;

    activityCount.textContent = activityHistory.length;

    if (activityHistory.length === 0) {

        activityList.innerHTML = `
            <div class="activity-empty">
                <i class="fa-solid fa-clock"></i>
                <h3>No Recent Activity</h3>
                <p>
                    Your activities will appear here when you
                    upload, download, save or manage files.
                </p>
            </div>
        `;

        return;
    }

    activityList.innerHTML = "";

    activityHistory.forEach(function(activity) {

        const card = document.createElement("div");
        card.className = "activity-card";

        const iconContainer = document.createElement("div");
        iconContainer.className = "activity-icon";

        const icon = document.createElement("i");
        icon.className = activity.icon;

        iconContainer.appendChild(icon);

        const content = document.createElement("div");
        content.className = "activity-content";

        const title = document.createElement("h3");
        title.textContent = activity.title;

        const description = document.createElement("p");
        description.textContent = activity.description;

        const timestamp = document.createElement("small");
        timestamp.textContent =
            formatActivityDate(activity.timestamp);

        content.append(title, description, timestamp);
        card.append(iconContainer, content);

        activityList.appendChild(card);
    });
}

function validateVaultFile(file) {

    if (!file) {
        return "No file selected.";
    }

    if (file.size > MAX_FILE_SIZE) {
        return "File exceeds the 50 MB upload limit.";
    }

    const extension =
        file.name.split(".").pop().toLowerCase();

    if (!ALLOWED_FILE_EXTENSIONS.includes(extension)) {
        return "This file type is not supported.";
    }

    return null;
}

function section1Login(event) {

    if (event) {
        event.preventDefault();
    }

    const nameInput = document.getElementById("Name");
    const rollInput = document.getElementById("Roll");
    const departInput = document.getElementById("Depart");

    if (!nameInput || !rollInput || !departInput) {
        return;
    }

    const name = nameInput.value.trim();
    const roll = rollInput.value.trim();
    const depart = departInput.value.trim();

    if (!name || !roll || !depart) {

        alert("Please enter all your details.");
        return;
    }

    const resultName = document.getElementById("resul_log");
    const resultRoll = document.getElementById("resul_log1");
    const resultDepart = document.getElementById("resul_log2");
    const sidebarName = document.getElementById("sidebarStudentName");

    if (resultName) resultName.textContent = name;
    if (resultRoll) resultRoll.textContent = roll;
    if (resultDepart) resultDepart.textContent = depart;
    if (sidebarName) sidebarName.textContent = name;

    // Keep the requests list scoped to the currently signed-in student.
    currentUserKey = createUserKey(roll, depart);
    activeOrderSearch = "";

    if (orderSearchInput) orderSearchInput.value = "";
    if (orderSearchMessage) orderSearchMessage.textContent = "";

    const loginSection = document.getElementById("section1");
    const dashboardSection = document.getElementById("section2");

    if (loginSection) loginSection.style.display = "none";
    if (dashboardSection) dashboardSection.style.display = "block";

    recordActivity(
        "Student Logged In",
        name + " successfully logged into the dashboard.",
        "fa-solid fa-right-to-bracket"
    );

    displayVaultFiles();
    refreshOrderVaultDropdown();
    displayRecentActivities();
    displayOrders();
    refreshQrOrderDropdown();
    renderCampusFiles();

    window.scrollTo(0, 0);
}

function toggleSidebar() {

    const sidebar = document.querySelector(".sidebar");
    const toggleButton = document.querySelector(".mobile-menu-toggle");
    const overlay = document.querySelector(".sidebar-overlay");

    if (sidebar) {
        const isOpen = sidebar.classList.toggle("active");

        if (toggleButton) {
            toggleButton.classList.toggle("active", isOpen);
            toggleButton.setAttribute("aria-expanded", String(isOpen));
        }

        if (overlay) {
            overlay.classList.toggle("active", isOpen);
        }
    }
}

function closeSidebar() {

    const sidebar = document.querySelector(".sidebar");
    const toggleButton = document.querySelector(".mobile-menu-toggle");
    const overlay = document.querySelector(".sidebar-overlay");

    if (sidebar) sidebar.classList.remove("active");

    if (toggleButton) {
        toggleButton.classList.remove("active");
        toggleButton.setAttribute("aria-expanded", "false");
    }

    if (overlay) overlay.classList.remove("active");
}

document.addEventListener("click", function(event) {

    if (window.innerWidth > 767) return;

    const sidebar = document.querySelector(".sidebar");

    if (!sidebar || !sidebar.classList.contains("active")) {
        return;
    }

    const clickedInsideSidebar = sidebar.contains(event.target);

    const clickedToggle = event.target.closest(
        ".sidebar-toggle, .menu-toggle, .mobile-menu-toggle, .hamburger, .sidebar-brand"
    );

    if (!clickedInsideSidebar && !clickedToggle) {
        closeSidebar();
    }
});

function logoutUser() {

    if (!confirm("Do you really want to log out?\n\nClick OK to log out or Cancel to stay logged in.")) {
        return;
    }

    const studentName = document.getElementById("resul_log");

    const name = studentName ?
        studentName.textContent :
        "Student";

    recordActivity(
        "Student Logged Out",
        name + " logged out of the dashboard.",
        "fa-solid fa-right-from-bracket"
    );

    const dashboardSection = document.getElementById("section2");
    const loginSection = document.getElementById("section1");

    if (dashboardSection) dashboardSection.style.display = "none";
    if (loginSection) loginSection.style.display = "flex";

    closeSidebar();

    currentUserKey = "";
    activeOrderSearch = "";

    if (orderSearchInput) orderSearchInput.value = "";
    if (orderSearchMessage) orderSearchMessage.textContent = "";
    displayOrders();

    ["Name", "Roll", "Depart"].forEach(function(id) {

        const element = document.getElementById(id);

        if (element) {
            element.value = "";
        }
    });

    window.scrollTo(0, 0);
}

function toggleTheme() {

    document.body.classList.toggle("dark-mode");

    updateThemeButton();
}

function updateThemeButton() {

    const themeIcon = document.getElementById("themeIcon");
    const themeText = document.getElementById("themeText");

    const darkMode =
        document.body.classList.contains("dark-mode");

    if (themeIcon) {

        themeIcon.className = darkMode ?
            "fa-solid fa-sun" :
            "fa-solid fa-moon";
    }

    if (themeText) {

        themeText.textContent = darkMode ?
            "Light Mode" :
            "Dark Mode";
    }
}

const vaultInput =
    document.getElementById("vaultFileInput");

const vaultList =
    document.getElementById("vaultFileList");

const vaultCount =
    document.getElementById("vaultFileCount");

function addFileToVault(file, source = "Direct Upload") {

    const error = validateVaultFile(file);

    if (error) {

        alert(file.name + ": " + error);
        return false;
    }

    const fileObject = {

        id: generateFileId(),

        name: file.name,

        size: file.size,

        file: file,

        url: URL.createObjectURL(file),

        expiryTime: Date.now() + VAULT_DURATION,

        source: source,

        detectedPages: null
    };

    vaultFiles.push(fileObject);

    recordActivity(
        "File Added to Temporary Vault",
        file.name +
        " was added to the Temporary File Vault. It will expire in 3 hours.",
        "fa-solid fa-box-archive"
    );

    displayVaultFiles();
    refreshOrderVaultDropdown();

    return true;
}

if (vaultInput) {

    vaultInput.addEventListener("change", function(event) {

        const selectedFiles =
            Array.from(event.target.files || []);

        if (!selectedFiles.length) return;

        let successCount = 0;

        selectedFiles.forEach(function(file) {

            if (addFileToVault(file, "Direct Upload")) {
                successCount++;
            }
        });

        if (successCount > 0) {

            const latestUploadedFile = vaultFiles[vaultFiles.length - 1];

            showFeature("liveOrderTrackingSection");

            const orderFileSelect = document.getElementById("orderVaultFile");

            if (latestUploadedFile && orderFileSelect) {
                orderFileSelect.value = latestUploadedFile.id;
                orderFileSelect.dispatchEvent(new Event("change", {
                    bubbles: true
                }));
            }
        }

        event.target.value = "";
    });
}

function removeExpiredVaultFiles() {

    const currentTime = Date.now();

    const activeFiles = [];
    const expiredFiles = [];

    vaultFiles.forEach(function(file) {

        if (file.expiryTime <= currentTime) {
            expiredFiles.push(file);
        } else {
            activeFiles.push(file);
        }
    });

    if (!expiredFiles.length) {
        return false;
    }

    expiredFiles.forEach(function(file) {

        URL.revokeObjectURL(file.url);

        if (savedPdfToVaultId === file.id) {
            savedPdfToVaultId = null;
        }

        recordActivity(
            "Temporary File Expired",
            file.name +
            " automatically expired after 3 hours.",
            "fa-solid fa-hourglass-end"
        );
    });

    vaultFiles = activeFiles;

    return true;
}

function displayVaultFiles() {

    if (!vaultList || !vaultCount) return;

    removeExpiredVaultFiles();

    const currentTime = Date.now();

    vaultList.innerHTML = "";

    vaultCount.textContent =
        vaultFiles.length +
        (vaultFiles.length === 1 ? " File" : " Files");

    if (!vaultFiles.length) {

        vaultList.innerHTML = `
            <div class="vault-empty">
                <i class="fa-solid fa-folder-open"></i>
                <p>No files uploaded yet.</p>
            </div>
        `;

        refreshOrderVaultDropdown();
        return;
    }

    vaultFiles.forEach(function(file) {

        const remaining = file.expiryTime - currentTime;

        const card = document.createElement("div");
        card.className = "vault-file-card";

        const info = document.createElement("div");
        info.className = "vault-file-info";

        const fileName = document.createElement("h4");
        fileName.textContent = file.name;

        const fileSize = document.createElement("p");
        fileSize.textContent = formatFileSize(file.size);

        const sourceInfo = document.createElement("p");

        sourceInfo.textContent =
            file.source === "PDF Preview" ?
            "Added from PDF Preview" :
            "Uploaded directly";

        const timer = document.createElement("span");
        timer.className = "vault-countdown";

        timer.textContent =
            "Expires in " + formatRemainingTime(remaining);

        info.append(fileName, fileSize, sourceInfo, timer);

        const actions = document.createElement("div");
        actions.className = "vault-actions";

        const download = document.createElement("a");

        download.href = file.url;
        download.download = file.name;
        download.className = "vault-download";
        download.innerHTML = '<i class="fa-solid fa-download"></i>';
        download.title = "Download file";

        download.addEventListener("click", function() {

            recordActivity(
                "Vault File Downloaded",
                file.name + " was downloaded from the vault.",
                "fa-solid fa-download"
            );
        });

        const deleteButton = document.createElement("button");

        deleteButton.type = "button";
        deleteButton.className = "vault-delete";
        deleteButton.innerHTML = '<i class="fa-solid fa-trash"></i>';
        deleteButton.title = "Delete file";

        deleteButton.addEventListener("click", function() {
            deleteVaultFile(file.id);
        });

        actions.append(download, deleteButton);
        card.append(info, actions);

        vaultList.appendChild(card);
    });

    refreshOrderVaultDropdown();
}

function deleteVaultFile(id) {

    const file = vaultFiles.find(function(item) {
        return item.id === id;
    });

    if (!file) return;

    URL.revokeObjectURL(file.url);

    vaultFiles = vaultFiles.filter(function(item) {
        return item.id !== id;
    });

    if (savedPdfToVaultId === id) {
        savedPdfToVaultId = null;
    }

    if (orderVaultFile && orderVaultFile.value === id) {

        orderVaultFile.value = "";

        clearOrderEstimate();
    }

    recordActivity(
        "Vault File Deleted",
        file.name + " was deleted from the Temporary File Vault.",
        "fa-solid fa-trash"
    );

    displayVaultFiles();
    refreshOrderVaultDropdown();
}

function startVaultTimer() {

    if (vaultTimer) {
        clearInterval(vaultTimer);
    }

    vaultTimer = setInterval(function() {

        displayVaultFiles();
        renderCampusFiles();

    }, 1000);
}

function configurePdfWorker(pdfjs) {

    if (!pdfjs || !pdfjs.GlobalWorkerOptions) {
        throw new Error("PDF.js worker configuration is unavailable.");
    }

    pdfjs.GlobalWorkerOptions.workerSrc =
        "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

    return pdfjs;
}

function loadPdfLibrary() {

    if (window.pdfjsLib) {

        return Promise.resolve(
            configurePdfWorker(window.pdfjsLib)
        );
    }

    if (pdfLibraryPromise) {
        return pdfLibraryPromise;
    }

    pdfLibraryPromise = new Promise(function(resolve, reject) {

        const script = document.createElement("script");

        script.src =
            "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";

        script.onload = function() {

            if (!window.pdfjsLib) {

                pdfLibraryPromise = null;

                reject(
                    new Error("PDF.js could not be initialized.")
                );

                return;
            }

            try {

                resolve(
                    configurePdfWorker(window.pdfjsLib)
                );

            } catch (error) {

                pdfLibraryPromise = null;
                reject(error);
            }
        };

        script.onerror = function() {

            pdfLibraryPromise = null;

            reject(
                new Error("Unable to load the PDF page-counting library.")
            );
        };

        document.head.appendChild(script);
    });

    return pdfLibraryPromise;
}

async function getPdfPageCount(file) {

    if (!isPdfFile(file)) {

        throw new Error(
            "Only PDF documents support automatic page counting."
        );
    }

    const pdfjs = await loadPdfLibrary();

    const arrayBuffer = await file.arrayBuffer();

    const pdf = await pdfjs.getDocument({
        data: new Uint8Array(arrayBuffer)
    }).promise;

    const pageCount = pdf.numPages;

    if (!Number.isInteger(pageCount) || pageCount < 1) {

        throw new Error(
            "Could not determine the PDF page count."
        );
    }

    return pageCount;
}

const orderVaultFile =
    document.getElementById("orderVaultFile");

const orderSelectedFileInfo =
    document.getElementById("orderSelectedFileInfo");

const orderSelectedFileName =
    document.getElementById("orderSelectedFileName");

const orderVaultMessage =
    document.getElementById("orderVaultMessage");

function showOrderVaultMessage(message, type = "") {

    if (!orderVaultMessage) return;

    orderVaultMessage.textContent = message;

    orderVaultMessage.className = type ?
        "order-vault-message " + type :
        "order-vault-message";
}

function updateSelectedOrderFileInfo() {

    if (!orderSelectedFileName || !orderVaultFile) return;

    const selectedId = orderVaultFile.value;

    const selectedFile = vaultFiles.find(function(file) {

        return file.id === selectedId &&
            file.expiryTime > Date.now() &&
            isSupportedOrderFile(file);
    });

    if (!selectedFile) {

        orderSelectedFileName.textContent =
            "No document selected";

        if (orderSelectedFileInfo) {
            orderSelectedFileInfo.classList.remove("selected");
        }

        return;
    }

    orderSelectedFileName.textContent =
        selectedFile.name + " | " +
        formatFileSize(selectedFile.size);

    if (orderSelectedFileInfo) {
        orderSelectedFileInfo.classList.add("selected");
    }
}

function refreshOrderVaultDropdown() {

    if (!orderVaultFile) return;

    removeExpiredVaultFiles();

    const previousSelection = orderVaultFile.value;

    orderVaultFile.innerHTML = "";

    const availableFiles = vaultFiles.filter(function(file) {

        return file.expiryTime > Date.now() &&
            isSupportedOrderFile(file);
    });

    const placeholder = document.createElement("option");

    placeholder.value = "";

    placeholder.textContent = availableFiles.length ?
        "Select a file from your vault" :
        "No supported files available in Temporary File Vault";

    orderVaultFile.appendChild(placeholder);

    availableFiles.forEach(function(file) {

        const option = document.createElement("option");

        option.value = file.id;

        option.textContent =
            file.name + " (" + formatFileSize(file.size) + ")";

        orderVaultFile.appendChild(option);
    });

    const selectionExists = availableFiles.some(function(file) {

        return file.id === previousSelection;
    });

    orderVaultFile.value =
        selectionExists ? previousSelection : "";

    orderVaultFile.disabled = availableFiles.length === 0;

    showOrderVaultMessage(
        availableFiles.length ?
        availableFiles.length +
        (availableFiles.length === 1 ?
            " file available for printing." :
            " files available for printing.") :
        "Upload a supported file to your Temporary File Vault first.",
        availableFiles.length ? "success" : "error"
    );

    updateSelectedOrderFileInfo();
}

if (orderVaultFile) {

    orderVaultFile.addEventListener("change", function() {

        updateSelectedOrderFileInfo();

        const selectedFile = vaultFiles.find(function(file) {

            return file.id === orderVaultFile.value &&
                file.expiryTime > Date.now() &&
                isSupportedOrderFile(file);
        });

        if (selectedFile) {

            recordActivity(
                "Printing Document Selected",
                selectedFile.name + " selected for printing.",
                "fa-solid fa-file-lines"
            );

            handleOrderDocumentSelection(selectedFile);

        } else {

            const orderPdfPreviewSection = document.getElementById("orderPdfPreviewSection");
            const liveOrderWorkspace = document.querySelector(".live-order-workspace");
            const orderPdfCanvasContainer = document.getElementById("orderPdfCanvasContainer");
            if (orderPdfPreviewSection) orderPdfPreviewSection.style.display = "none";
            if (liveOrderWorkspace) liveOrderWorkspace.classList.remove("has-order-preview");
            if (orderPdfCanvasContainer) orderPdfCanvasContainer.innerHTML = '<div class="pdf-render-placeholder">Select a document to preview it here.</div>';

            pageCountRequest++;

            clearOrderEstimate();

            const pageDisplay =
                document.getElementById("detectedPageCount");

            const pageMessage =
                document.getElementById("pageCountMessage");

            if (pageDisplay) pageDisplay.textContent = "--";

            const pagesInput = document.getElementById("orderPages");
            if (pagesInput) pagesInput.value = "";

            if (pageMessage) {

                pageMessage.textContent =
                    "Select a file. PDF page counts are detected automatically; DOCX and text page counts are estimated from their content.";

                pageMessage.className = "page-count-message";
            }

            showOrderVaultMessage(
                "Please select an available file.",
                "error"
            );
        }
    });
}

/* ==========================================
   COST ESTIMATOR
========================================== */

function updateCostEstimate() {

    const selectedFile = getCurrentOrderFile();

    const serviceInput = document.getElementById("orderService");
    const copiesInput = document.getElementById("orderCopies");
    const pagesInput = document.getElementById("orderPages");
    const sidesInput = document.getElementById("orderSides");

    if (
        !selectedFile ||
        !serviceInput ||
        !copiesInput ||
        !pagesInput ||
        !sidesInput
    ) {
        latestEstimate = null;
        updateEstimateDisplay();
        return;
    }

    const totalPages = Number(pagesInput.value);
    const selectionInput = document.getElementById("orderPageSelection");
    const selectedPages = parsePageSelection(selectionInput ? selectionInput.value : "All", totalPages);
    const copies = Number(copiesInput.value);

    if (
        !Number.isInteger(totalPages) ||
        totalPages < 1 ||
        totalPages > 10000 ||
        !selectedPages || selectedPages.length < 1 ||
        !Number.isInteger(copies) ||
        copies < 1 ||
        copies > 500
    ) {
        latestEstimate = null;
        updateEstimateDisplay();
        return;
    }

    latestEstimate = calculatePrintingCost({
        pages: selectedPages.length,
        copies: copies,
        service: serviceInput.value,
        sides: sidesInput.value,
        binding: "None"
    });

    updateEstimateDisplay();
}

function clearOrderEstimate() {

    latestEstimate = null;
    updateEstimateDisplay();
}

function updateEstimateDisplay() {

    const pageCount = document.getElementById("detectedPageCount");
    const printedPages = document.getElementById("estimatePrintedPages");
    const printingCharge = document.getElementById("estimatePrintingCharge");
    const finishingCharge = document.getElementById("estimateFinishingCharge");
    const total = document.getElementById("estimateTotal");

    if (latestEstimate) {

        if (pageCount) {
            pageCount.textContent = latestEstimate.pages;
        }

        if (printedPages) {
            printedPages.textContent = latestEstimate.printedPages;
        }

        if (printingCharge) {
            printingCharge.textContent =
                formatCurrency(latestEstimate.printingCharge);
        }

        if (finishingCharge) {
            finishingCharge.textContent =
                formatCurrency(latestEstimate.finishingCharge);
        }

        if (total) {
            total.textContent =
                formatCurrency(latestEstimate.total);
        }

    } else {

        if (pageCount) pageCount.textContent = "--";
        if (printedPages) printedPages.textContent = "--";
        if (printingCharge) printingCharge.textContent = "₹0.00";
        if (finishingCharge) finishingCharge.textContent = "₹0.00";
        if (total) total.textContent = "₹0.00";
    }

    updateCostEstimatorSummary();
}

function createCostEstimatorInterface() {

    const orderFormElement = document.getElementById("orderForm");

    if (!orderFormElement) return;

    if (!document.getElementById("pdfPageCountStatus")) {

        const status = document.createElement("div");

        status.id = "pdfPageCountStatus";
        status.hidden = true;

        status.innerHTML = `
            <span id="detectedPageCount">--</span>
            <p id="pageCountMessage" aria-live="polite"></p>
            <span id="estimatePrintedPages">--</span>
            <span id="estimatePrintingCharge">₹0.00</span>
            <span id="estimateFinishingCharge">₹0.00</span>
            <span id="estimateTotal">₹0.00</span>
        `;

        orderFormElement.appendChild(status);
    }

    const sides = document.getElementById("orderSides");
    const service = document.getElementById("orderService");
    const copies = document.getElementById("orderCopies");
    const pages = document.getElementById("orderPages");

    [sides, service].forEach(function(input) {

        if (input) {
            input.addEventListener("change", updateCostEstimate);
        }
    });

    if (copies) {
        copies.addEventListener("input", updateCostEstimate);
    }

    if (pages) {

        pages.addEventListener("input", function() {

            const selectedFile = getCurrentOrderFile();
            const value = Number(pages.value);

            if (selectedFile && Number.isInteger(value) && value > 0) {
                selectedFile.detectedPages = value;
            } else if (selectedFile) {
                selectedFile.detectedPages = null;
            }

            updateCostEstimate();
        });
    }

    const pageSelection = document.getElementById("orderPageSelection");
    if (pageSelection) {
        pageSelection.addEventListener("input", function() {
            const totalPages = Number(pages ? pages.value : 0);
            const selected = parsePageSelection(pageSelection.value, totalPages);
            const message = document.getElementById("pageSelectionMessage");
            if (message) {
                message.textContent = selected ?
                    selected.length + " page(s) selected." :
                    "Enter valid page numbers within the document page count.";
                message.className = selected ? "page-count-message success" : "page-count-message error";
            }
            updateCostEstimate();
            const currentFile = getCurrentOrderFile();
            const preview = document.getElementById("orderPdfCanvasContainer");
            if (currentFile && preview && isPdfFile(currentFile)) {
                renderPdfPages(currentFile.file, preview, selected || []);
            }
        });
    }
}

function createDashboardCostEstimator() {}


/* ==========================================
   DOCUMENT PREVIEW
========================================== */

let orderPreviewObjectUrl = null;

function fileNameForPageCount(selectedFile) {
    return String((selectedFile && selectedFile.name) || "").toLowerCase();
}

function estimateTextDocumentPages(text) {
    const normalized = String(text || "").trim();
    if (!normalized) return 1;
    // A practical estimate only: DOCX pagination depends on fonts, margins and printer layout.
    const words = normalized.split(/\s+/).filter(Boolean).length;
    return Math.max(1, Math.ceil(words / 450));
}

/**
 * Render every page of a selected PDF into the Live Order Tracking preview.
 * Uses the same PDF.js loader as automatic page-count detection.
 */
async function renderPdfPages(file, previewContainer, selectedPageNumbers) {

    if (!file || !previewContainer) return;

    const loadingMessage = document.createElement("div");
    loadingMessage.className = "pdf-render-placeholder";
    loadingMessage.textContent = "Loading PDF pages...";
    previewContainer.replaceChildren(loadingMessage);

    try {

        const pdfjs = await loadPdfLibrary();
        const arrayBuffer = await file.arrayBuffer();
        const pdf = await pdfjs.getDocument({
            data: new Uint8Array(arrayBuffer)
        }).promise;

        previewContainer.replaceChildren();

        const pagesToRender = Array.isArray(selectedPageNumbers) && selectedPageNumbers.length ?
            selectedPageNumbers : Array.from({
                length: pdf.numPages
            }, (_, index) => index + 1);

        for (const pageNumber of pagesToRender) {
            if (pageNumber < 1 || pageNumber > pdf.numPages) continue;
            const page = await pdf.getPage(pageNumber);
            const baseViewport = page.getViewport({
                scale: 1
            });
            const availableWidth = Math.max(260, previewContainer.clientWidth - 40);
            const scale = Math.min(2, availableWidth / baseViewport.width);
            const viewport = page.getViewport({
                scale: scale
            });
            const outputScale = Math.min(window.devicePixelRatio || 1, 2);

            const pageWrapper = document.createElement("div");
            pageWrapper.className = "pdf-page-wrapper";

            const pageLabel = document.createElement("span");
            pageLabel.className = "pdf-page-label";
            pageLabel.textContent = "Page " + pageNumber + " of " + pdf.numPages;

            const canvas = document.createElement("canvas");
            canvas.className = "pdf-page-canvas";
            canvas.width = Math.floor(viewport.width * outputScale);
            canvas.height = Math.floor(viewport.height * outputScale);
            canvas.style.width = Math.floor(viewport.width) + "px";
            canvas.style.height = Math.floor(viewport.height) + "px";

            pageWrapper.appendChild(pageLabel);
            pageWrapper.appendChild(canvas);
            previewContainer.appendChild(pageWrapper);

            const context = canvas.getContext("2d");
            if (!context) {
                throw new Error("Your browser could not create a PDF preview canvas.");
            }

            await page.render({
                canvasContext: context,
                viewport: viewport,
                transform: outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : null
            }).promise;
        }

    } catch (error) {

        console.error("PDF preview rendering error:", error);

        const errorMessage = document.createElement("div");
        errorMessage.className = "pdf-render-error";
        errorMessage.textContent =
            "Unable to display this PDF preview. You can still continue with your printing order.";
        previewContainer.replaceChildren(errorMessage);
    }
}

async function renderOrderDocumentPreview(selectedFile, previewContainer) {

    if (!previewContainer || !selectedFile || !selectedFile.file) return;

    if (orderPreviewObjectUrl) {
        URL.revokeObjectURL(orderPreviewObjectUrl);
        orderPreviewObjectUrl = null;
    }

    previewContainer.innerHTML = "";

    const file = selectedFile.file;
    const fileName = (selectedFile.name || file.name || "").toLowerCase();

    if (isPdfFile(selectedFile)) {
        const totalPages = Number(document.getElementById("orderPages")?.value || selectedFile.detectedPages || 0);
        const selection = document.getElementById("orderPageSelection");
        const selectedPages = parsePageSelection(selection ? selection.value : "All", totalPages);
        await renderPdfPages(file, previewContainer, selectedPages || undefined);
        return;
    }

    if (fileName.endsWith(".docx")) {
        const loading = document.createElement("div");
        loading.className = "pdf-render-placeholder";
        loading.textContent = "Reading Word document...";
        previewContainer.appendChild(loading);

        try {
            if (!window.mammoth || typeof window.mammoth.extractRawText !== "function") {
                throw new Error("The DOCX preview library did not load.");
            }

            const arrayBuffer = await file.arrayBuffer();
            const result = await window.mammoth.extractRawText({
                arrayBuffer: arrayBuffer
            });
            const content = (result && result.value ? result.value : "").trim();

            const textPreview = document.createElement("pre");
            textPreview.className = "order-document-text-preview";
            textPreview.textContent = content || "This Word document contains no extractable text.";
            previewContainer.replaceChildren(textPreview);

            selectedFile.detectedPages = estimateTextDocumentPages(content);
        } catch (error) {
            console.error("DOCX preview error:", error);
            const errorMessage = document.createElement("div");
            errorMessage.className = "pdf-render-error";
            errorMessage.textContent = "Unable to display the text in this DOCX file. Please check that the document is a valid .docx file.";
            previewContainer.replaceChildren(errorMessage);
        }
        return;
    }

    if (fileName.endsWith(".txt")) {

        const loading = document.createElement("div");
        loading.className = "pdf-render-placeholder";
        loading.textContent = "Loading text preview...";

        previewContainer.appendChild(loading);

        try {

            const content = await file.text();

            const textPreview = document.createElement("pre");
            textPreview.className = "order-document-text-preview";
            textPreview.textContent = content || "This text file is empty.";

            previewContainer.replaceChildren(textPreview);

        } catch (error) {

            previewContainer.textContent =
                "Unable to read this text file.";
        }

        return;
    }

    if (/\.(png|jpe?g|gif|webp|bmp)$/i.test(fileName)) {

        orderPreviewObjectUrl = URL.createObjectURL(file);

        const imagePreview = document.createElement("img");

        imagePreview.className = "order-document-image-preview";
        imagePreview.alt = "Preview of " + (selectedFile.name || file.name);
        imagePreview.src = orderPreviewObjectUrl;

        previewContainer.appendChild(imagePreview);
        return;
    }

    const message = document.createElement("div");

    message.className = "pdf-render-placeholder";

    message.textContent =
        "Preview is currently available for PDF, DOCX, TXT and image files. This document is still available for printing.";

    previewContainer.appendChild(message);
}


/* ==========================================
   ORDER DOCUMENT SELECTION
========================================== */

async function handleOrderDocumentSelection(selectedFile) {

    const orderPdfPreviewSection =
        document.getElementById("orderPdfPreviewSection");

    const orderPdfCanvasContainer =
        document.getElementById("orderPdfCanvasContainer");

    const orderPdfPreviewFileName =
        document.getElementById("orderPdfPreviewFileName");

    const liveOrderWorkspace =
        document.querySelector(".live-order-workspace");

    if (orderPdfPreviewSection && orderPdfCanvasContainer) {

        orderPdfPreviewSection.style.display = "block";

        if (liveOrderWorkspace) {
            liveOrderWorkspace.classList.add("has-order-preview");
        }

        if (orderPdfPreviewFileName) {
            orderPdfPreviewFileName.textContent = selectedFile.name;
        }

        await renderOrderDocumentPreview(
            selectedFile,
            orderPdfCanvasContainer
        );
    }

    const requestId = ++pageCountRequest;

    const pageDisplay = document.getElementById("detectedPageCount");
    const message = document.getElementById("pageCountMessage");

    if (!pageDisplay || !message) return;

    pageDisplay.textContent = "...";

    const pagesInput = document.getElementById("orderPages");

    if (pagesInput) pagesInput.value = "";

    latestEstimate = null;
    updateEstimateDisplay();

    if (!isPdfFile(selectedFile)) {

        if (pagesInput) {
            pagesInput.value = selectedFile.detectedPages || 1;
        }

        pageDisplay.textContent = selectedFile.detectedPages || "1";

        message.textContent = fileNameForPageCount(selectedFile).endsWith(".docx") ?
            "DOCX text is displayed below. Its page count is estimated from the extracted text; actual pagination may vary with document formatting." :
            "Page count is estimated for this file. Choose the page numbers you want to print.";

        message.className = "page-count-message";

        updateCostEstimate();
        return;
    }

    try {

        const pdfjs = await loadPdfLibrary();

        const arrayBuffer = await selectedFile.file.arrayBuffer();

        if (requestId !== pageCountRequest) return;

        const pdf = await pdfjs.getDocument({
            data: new Uint8Array(arrayBuffer)
        }).promise;

        if (requestId !== pageCountRequest) return;

        selectedFile.detectedPages = pdf.numPages;

        if (pagesInput) {
            pagesInput.value = pdf.numPages;
            pagesInput.placeholder = "Detected automatically";
        }

        pageDisplay.textContent = pdf.numPages;

        message.textContent =
            "Page count detected automatically from your PDF.";

        message.className = "page-count-message success";

        updateCostEstimate();

    } catch (error) {

        console.error("PDF page count error:", error);

        pageDisplay.textContent = "--";

        message.textContent =
            "Unable to detect pages. Please enter the page count manually.";

        message.className = "page-count-message error";
    }
}


/* ==========================================
   PRINTING COST CALCULATION
========================================== */

function calculatePrintingCost(data) {

    const pages = Number(data.pages);
    const copies = Number(data.copies);

    if (
        !Number.isInteger(pages) ||
        pages < 1 ||
        !Number.isInteger(copies) ||
        copies < 1
    ) {
        return null;
    }

    const printedPages = pages * copies;

    let rate = 0;

    if (data.service === "Black & White") {

        rate = PRINT_RATES.blackWhite;

    } else if (data.service === "Colour") {

        rate = PRINT_RATES.colour;

    } else {

        return null;
    }

    const printingCharge = printedPages * rate;

    const finishingCharge = 0;
    const total = printingCharge;

    return {
        pages: pages,
        copies: copies,
        printedPages: printedPages,
        service: data.service,
        rate: rate,
        sides: data.sides,
        binding: data.binding,
        printingCharge: printingCharge,
        finishingCharge: finishingCharge,
        total: total
    };
}

function getCurrentOrderFile() {

    if (!orderVaultFile || !orderVaultFile.value) {
        return null;
    }

    return vaultFiles.find(function(file) {

        return file.id === orderVaultFile.value &&
            file.expiryTime > Date.now() &&
            isSupportedOrderFile(file);

    }) || null;
}


/* ==========================================
   COST ESTIMATOR SUMMARY
========================================== */

function renderDashboardEstimate() {}

function updateCostEstimatorSummary() {

    displayCostOrderHistory();
    renderLatestCostSummary();
}

function renderLatestCostSummary() {

    const container = document.getElementById("latestCostSummary");

    const continueButton =
        document.getElementById("continueToQrPassButton");

    if (!container) return;

    const order = printingOrders[0];

    if (!order) {

        container.innerHTML = `
            <div class="orders-empty">
                <i class="fa-solid fa-calculator"></i>
                <h3>Your order estimate will appear here</h3>
                <p>Place an order from Live Order Tracking to view its cost breakdown.</p>
            </div>
        `;

        if (continueButton) {
            continueButton.disabled = true;
        }

        return;
    }

    const safe = value => escapeHTML(String(value ?? "—"));

    const total = order.pricePending ?
        "To be confirmed" :
        formatCurrency(order.estimatedCost);

    container.innerHTML = `
        <article class="latest-cost-card">
            <p class="heading-tag">LATEST ORDER COST BREAKDOWN</p>
            <h2>${safe(order.documentName)}</h2>
            <p class="cost-tracking-id">Tracking ID: ${safe(order.trackingId)}</p>

            <div class="latest-cost-grid">

                <div class="latest-cost-item">
                    <small>PRINTING TYPE</small>
                    <strong>${safe(order.service)}</strong>
                </div>

                <div class="latest-cost-item">
                    <small>PAGES TO PRINT</small>
                    <strong>${order.pageCountPending ? "Pending confirmation" : safe(order.pageSelection || "All pages")}</strong>
                </div>

                <div class="latest-cost-item">
                    <small>NUMBER OF COPIES</small>
                    <strong>${safe(order.copies)}</strong>
                </div>

                <div class="latest-cost-item">
                    <small>PRINTING SIDES</small>
                    <strong>${safe(order.sides)}</strong>
                </div>

                <div class="latest-cost-item">
                    <small>ORIENTATION</small>
                    <strong>${safe(order.orientation)}</strong>
                </div>

                <div class="latest-cost-item">
                    <small>PRINTING CHARGE</small>
                    <strong>${order.pricePending ? "Pending" : formatCurrency(order.printingCharge)}</strong>
                </div>

            </div>

            <div class="latest-cost-total">
                <span>ESTIMATED TOTAL</span>
                <strong>${total}</strong>
            </div>
        </article>
    `;

    if (continueButton) {
        continueButton.disabled = false;
    }
}

function continueToQrPass() {

    const order = printingOrders[0];

    if (!order) {
        alert("Please place a printing order first.");
        return;
    }

    selectedQrOrderId = order.id;

    refreshQrOrderDropdown();
    renderQrPass(order.id);

    showFeature("qrCollectionPassSection");
}


/* ==========================================
   COST ORDER HISTORY
========================================== */

function displayCostOrderHistory() {

    const history = document.getElementById("costOrderHistory");
    const count = document.getElementById("costOrderCount");

    if (!history || !count) return;

    count.textContent =
        printingOrders.length +
        (printingOrders.length === 1 ? " Order" : " Orders");

    history.innerHTML = "";

    if (!printingOrders.length) {

        history.innerHTML = `
            <div class="orders-empty">
                <i class="fa-solid fa-calculator"></i>
                <h3>No Cost History Yet</h3>
                <p>
                    Your printing order estimates will appear here
                    after placing an order.
                </p>
            </div>
        `;

        return;
    }

    printingOrders.forEach(function(order) {

        const card = document.createElement("article");
        card.className = "order-card";

        const heading = document.createElement("div");
        heading.className = "order-card-top";

        const titleGroup = document.createElement("div");

        const title = document.createElement("h3");
        title.textContent = order.documentName;

        const tracking = document.createElement("span");
        tracking.className = "order-tracking-id";
        tracking.textContent = "Tracking ID: " + order.trackingId;

        titleGroup.append(title, tracking);

        const badge = document.createElement("span");

        badge.className =
            "order-status-badge " +
            getOrderBadgeClass(order.statusIndex);

        badge.textContent = ORDER_STATUSES[order.statusIndex];

        heading.append(titleGroup, badge);

        const details = document.createElement("div");
        details.className = "order-details-grid";

        const items = [
            ["PRINT TYPE", order.service],
            ["PAGES TO PRINT", order.pageCountPending ? "Pending confirmation" : (order.pageSelection || "All pages")],
            ["TOTAL DOCUMENT PAGES", order.pageCountPending ? "Pending confirmation" : order.pages],
            ["COPIES", order.copies],
            ["PRINTED PAGES", order.pageCountPending ? "Pending confirmation" : order.printedPages],
        ];

        items.forEach(function(item) {

            const detail = document.createElement("div");
            detail.className = "order-detail-item";

            const label = document.createElement("small");
            label.textContent = item[0];

            const value = document.createElement("strong");
            value.textContent = item[1];

            detail.append(label, value);
            details.appendChild(detail);
        });

        const price = document.createElement("div");
        price.className = "order-price-breakdown";

        price.innerHTML = `
            <div>
                <span>Printing charge</span>
                <strong>${formatCurrency(order.printingCharge)}</strong>
            </div>
            <div class="order-price-total">
                <span>Estimated Total</span>
                <strong>${order.pricePending ? "To be confirmed" : formatCurrency(order.estimatedCost)}</strong>
            </div>
        `;

        const date = document.createElement("small");
        date.textContent = "Placed: " + formatOrderDate(order.createdAt);

        card.append(heading, details, price, date);
        history.appendChild(card);
    });
}


/* ==========================================
   ORDER SUBMISSION
========================================== */

const orderForm = document.getElementById("orderForm");
const ordersList = document.getElementById("ordersList");
const orderCount = document.getElementById("orderCount");
const orderSearchInput = document.getElementById("orderSearchInput");
const orderSearchMessage = document.getElementById("orderSearchMessage");

function generateTrackingId() {

    const date = new Date();

    const datePart = [
        String(date.getFullYear()).slice(-2),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0")
    ].join("");

    const randomPart =
        Math.random().toString(36).substring(2, 7).toUpperCase();

    const trackingId = "AFA-" + datePart + "-" + randomPart;

    const exists = printingOrders.some(function(order) {
        return order.trackingId === trackingId;
    });

    return exists ? generateTrackingId() : trackingId;
}

if (orderForm) {

    orderForm.addEventListener("submit", async function(event) {

        event.preventDefault();

        if (isPlacingOrder) return;

        const documentInput = document.getElementById("orderVaultFile");
        const serviceInput = document.getElementById("orderService");
        const copiesInput = document.getElementById("orderCopies");
        const pagesInput = document.getElementById("orderPages");
        const pageSelectionInput = document.getElementById("orderPageSelection");
        const orientationInput = document.getElementById("orderOrientation");
        const notesInput = document.getElementById("orderNotes");
        const sidesInput = document.getElementById("orderSides");
        const submitButton = document.getElementById("placeOrderButton");

        if (
            !documentInput ||
            !serviceInput ||
            !copiesInput ||
            !pagesInput ||
            !orientationInput ||
            !notesInput ||
            !sidesInput
        ) {
            alert("Some order form fields are missing.");
            return;
        }

        const selectedFile = vaultFiles.find(function(file) {

            return file.id === documentInput.value &&
                file.expiryTime > Date.now() &&
                isSupportedOrderFile(file);
        });

        if (!selectedFile) {

            alert(
                "Please select an available supported file from your Temporary File Vault."
            );

            refreshOrderVaultDropdown();
            return;
        }

        const service = serviceInput.value;
        const copies = Number(copiesInput.value);
        const pageCount = Number(pagesInput.value);
        const selectedPages = parsePageSelection(pageSelectionInput ? pageSelectionInput.value : "All", pageCount);
        const orientation = orientationInput.value;
        const notes = notesInput.value.trim();
        const sides = sidesInput.value;
        const binding = "None";

        if (!service) {
            alert("Please select a printing type.");
            return;
        }

        if (
            !Number.isInteger(copies) ||
            copies < 1 ||
            copies > 500
        ) {
            alert("Enter a valid number of copies (1–500).");
            return;
        }

        if (
            !Number.isInteger(pageCount) ||
            pageCount < 1 ||
            pageCount > 10000
        ) {
            alert("Enter a valid total document page count (1–10,000).");
            pagesInput.focus();
            return;
        }

        if (!selectedPages || !selectedPages.length) {
            alert("Enter valid pages to print, such as 1, 3, 5 or 2-6. Page numbers must be within the document.");
            if (pageSelectionInput) pageSelectionInput.focus();
            return;
        }

        isPlacingOrder = true;

        if (submitButton) {
            submitButton.disabled = true;
            submitButton.innerHTML =
                '<i class="fa-solid fa-spinner fa-spin"></i> Processing...';
        }

        try {

            if (
                !vaultFiles.some(function(file) {
                    return file.id === selectedFile.id &&
                        file.expiryTime > Date.now();
                })
            ) {
                alert("The selected document has expired. Please select another.");
                refreshOrderVaultDropdown();
                return;
            }

            selectedFile.detectedPages = pageCount;

            const cost = calculatePrintingCost({
                pages: selectedPages.length,
                copies: copies,
                service: service,
                sides: sides,
                binding: binding
            });

            if (!cost) {
                alert("Unable to calculate the printing cost.");
                return;
            }

            const studentName = document.getElementById("resul_log");
            const studentRoll = document.getElementById("resul_log1");

            const trackingId = generateTrackingId();

            const order = {

                id: generateFileId(),
                trackingId: trackingId,
                collectionCode: generateUniqueCollectionCode(),

                studentName: studentName ?
                    studentName.textContent : "Student",

                rollNumber: studentRoll ?
                    studentRoll.textContent : "",

                department: document.getElementById("resul_log2") ?
                    document.getElementById("resul_log2").textContent : "",

                ownerKey: currentUserKey,

                documentId: selectedFile.id,
                documentName: selectedFile.name,

                service: service,
                copies: copies,
                pages: pageCount,
                selectedPages: selectedPages,
                pageSelection: selectedPages.join(", "),
                pagesToPrint: selectedPages.length,
                pageCountPending: false,
                printedPages: cost.printedPages,

                orientation: orientation,
                sides: sides,
                binding: binding,

                printingCharge: cost.printingCharge,
                finishingCharge: cost.finishingCharge,
                estimatedCost: cost.total,
                pricePending: false,

                notes: notes,

                statusIndex: 0,

                createdAt: new Date(),

                statusHistory: [{
                    status: ORDER_STATUSES[0],
                    timestamp: new Date()
                }]
            };

            printingOrders.unshift(order);

            recordActivity(
                "Printing Order Placed",
                "Order " + trackingId +
                " placed for " + selectedFile.name +
                ". Estimated cost: " + formatCurrency(cost.total),
                "fa-solid fa-truck-fast"
            );

            orderForm.reset();

            copiesInput.value = 1;

            if (sidesInput) {
                sidesInput.value = "Single-sided";
            }

            const pageDisplay =
                document.getElementById("detectedPageCount");

            const pageMessage =
                document.getElementById("pageCountMessage");

            if (pageDisplay) {
                pageDisplay.textContent = "--";
            }

            if (pageMessage) {

                pageMessage.textContent =
                    "Select a file. PDF page counts are detected automatically; DOCX and text page counts are estimated from their content.";

                pageMessage.className = "page-count-message";
            }

            latestEstimate = null;
            pageCountRequest++;

            updateEstimateDisplay();
            updateSelectedOrderFileInfo();
            refreshOrderVaultDropdown();

            activeOrderSearch = "";

            if (orderSearchInput) {
                orderSearchInput.value = "";
            }

            if (orderSearchMessage) {
                orderSearchMessage.textContent = "";
                orderSearchMessage.style.color = "";
            }

            displayOrders();
            displayCostOrderHistory();
            refreshQrOrderDropdown();

            selectedQrOrderId = order.id;
            renderQrPass(order.id);

            // Open the separate Cost Estimator after placing the order.
            // No success confirmation popup is shown.
            showFeature("costEstimatorSection");

        } catch (error) {

            console.error("Order creation error:", error);

            alert(
                error.message ||
                "Unable to place your order. Please try again."
            );

        } finally {

            isPlacingOrder = false;

            if (submitButton) {
                submitButton.disabled = false;
                submitButton.innerHTML =
                    '<i class="fa-solid fa-paper-plane"></i> Place Order';
            }
        }
    });
}


/* ==========================================
   ORDER STATUS BADGE
========================================== */

function getOrderBadgeClass(statusIndex) {

    if (statusIndex === 4) return "completed";
    if (statusIndex === 3) return "ready";

    return "";
}


/* ==========================================
   ORDER TIMELINE
========================================== */

function createOrderTimeline(order) {

    const timeline = document.createElement("div");
    timeline.className = "order-timeline";

    ORDER_STATUSES.forEach(function(status, index) {

        const step = document.createElement("div");
        step.className = "timeline-step";

        if (index < order.statusIndex) {
            step.classList.add("completed");
        } else if (index === order.statusIndex) {
            step.classList.add("current");
        }

        const circle = document.createElement("div");
        circle.className = "timeline-circle";

        const icon = document.createElement("i");

        icon.className = index < order.statusIndex ?
            "fa-solid fa-check" :
            ORDER_STATUS_ICONS[index];

        circle.appendChild(icon);

        const label = document.createElement("strong");
        label.textContent = status;

        const timestamp = document.createElement("small");

        const historyEntry = (order.statusHistory || []).find(
            function(item) {
                return item.status === status;
            }
        );

        timestamp.textContent = historyEntry ?
            new Date(historyEntry.timestamp).toLocaleTimeString(
                "en-IN", {
                    hour: "2-digit",
                    minute: "2-digit"
                }
            ) :
            "Pending";

        step.append(circle, label, timestamp);
        timeline.appendChild(step);
    });

    return timeline;
}


/* ==========================================
   ORDER CARD
========================================== */

function createOrderCard(order) {

    const card = document.createElement("article");

    card.className = "order-card";
    card.id = "order-" + order.id;

    const top = document.createElement("div");
    top.className = "order-card-top";

    const titleGroup = document.createElement("div");

    const title = document.createElement("h3");
    title.textContent = order.documentName;

    const tracking = document.createElement("span");
    tracking.className = "order-tracking-id";
    tracking.textContent = "Tracking ID: " + order.trackingId;

    titleGroup.append(title, tracking);

    const badge = document.createElement("span");

    badge.className =
        "order-status-badge " +
        getOrderBadgeClass(order.statusIndex);

    const badgeIcon = document.createElement("i");

    badgeIcon.className =
        order.statusIndex === 4 ?
        "fa-solid fa-circle-check" :
        "fa-solid fa-clock";

    badge.append(
        badgeIcon,
        document.createTextNode(
            ORDER_STATUSES[order.statusIndex]
        )
    );

    top.append(titleGroup, badge);

    const details = document.createElement("div");
    details.className = "order-details-grid";

    const detailItems = [
        ["PRINT TYPE", order.service],
        ["COPIES", order.copies],
        [
            "PAGES TO PRINT",
            order.pageCountPending ? "Pending confirmation" : (order.pageSelection || "All pages")
        ],
        [
            "TOTAL DOCUMENT PAGES",
            order.pageCountPending ? "Pending confirmation" : order.pages
        ],
        [
            "PRINTED PAGES",
            order.pageCountPending ? "Pending confirmation" : order.printedPages
        ],
        ["ORIENTATION", order.orientation],
        ["PRINTING SIDES", order.sides || "Single-sided"],
    ];

    detailItems.forEach(function(item) {

        const detail = document.createElement("div");
        detail.className = "order-detail-item";

        const label = document.createElement("small");
        label.textContent = item[0];

        const value = document.createElement("strong");
        value.textContent = String(item[1] ?? "—");

        detail.append(label, value);
        details.appendChild(detail);
    });

    card.append(top, details);

    const priceBreakdown = document.createElement("div");
    priceBreakdown.className = "order-price-breakdown";

    const printingRow = document.createElement("div");
    printingRow.innerHTML = `
        <span>Printing charge</span>
        <strong>${formatCurrency(order.printingCharge)}</strong>
    `;

    const totalRow = document.createElement("div");
    totalRow.className = "order-price-total";

    totalRow.innerHTML = `
        <span>Estimated Total</span>
        <strong>${
            order.pricePending
                ? "To be confirmed"
                : formatCurrency(order.estimatedCost)
        }</strong>
    `;

    priceBreakdown.append(
        printingRow,
        totalRow
    );

    card.appendChild(priceBreakdown);

    if (order.notes) {

        const notes = document.createElement("div");
        notes.className = "order-notes";

        const notesIcon = document.createElement("i");
        notesIcon.className = "fa-solid fa-note-sticky";

        notes.append(
            notesIcon,
            document.createTextNode(" " + order.notes)
        );

        card.appendChild(notes);
    }

    const progressHeading = document.createElement("div");
    progressHeading.className = "order-progress-heading";

    const progressTitle = document.createElement("strong");
    progressTitle.textContent = "Order Progress";

    const progressNumber = document.createElement("span");

    progressNumber.textContent =
        Math.round(
            (order.statusIndex + 1) /
            ORDER_STATUSES.length * 100
        ) + "% Complete";

    progressHeading.append(progressTitle, progressNumber);

    const timeline = createOrderTimeline(order);

    const footer = document.createElement("div");
    footer.className = "order-card-footer";

    const created = document.createElement("small");

    created.textContent =
        "Placed: " + formatOrderDate(order.createdAt);

    const buttons = document.createElement("div");
    const canManageOrder = isOrderOwnedByCurrentUser(order);

    if (canManageOrder) {
        const advanceButton = document.createElement("button");

        advanceButton.type = "button";
        advanceButton.className = "demo-status-button";

        if (order.statusIndex >= ORDER_STATUSES.length - 1) {

            advanceButton.disabled = true;

            advanceButton.innerHTML =
                '<i class="fa-solid fa-check"></i> Order Completed';

        } else {

            advanceButton.innerHTML =
                '<i class="fa-solid fa-arrow-right"></i> Advance Demo Status';

            advanceButton.addEventListener("click", function() {
                advanceOrderStatus(order.id);
            });
        }

        const deleteButton = document.createElement("button");

        deleteButton.type = "button";
        deleteButton.className = "delete-order-button";

        deleteButton.innerHTML =
            '<i class="fa-solid fa-trash"></i> Remove';

        deleteButton.addEventListener("click", function() {
            deleteOrder(order.id);
        });

        buttons.append(advanceButton, deleteButton);
        footer.append(created, buttons);
    } else {
        const accessNote = document.createElement("small");
        accessNote.className = "order-private-note";
        accessNote.textContent = "Tracking result only — only the order owner can manage this request.";
        footer.append(created, accessNote);
    }

    card.append(progressHeading, timeline, footer);

    return card;
}


/* ==========================================
   DISPLAY ORDERS
========================================== */

function displayOrders() {

    if (!ordersList || !orderCount) return;

    // Keep the requests area empty until the user enters a tracking ID.
    // Do not automatically reveal even the current user's order cards.
    ordersList.innerHTML = "";
    orderCount.textContent = activeOrderSearch ? "Search Result" : "Private";

    if (!activeOrderSearch) {
        const empty = document.createElement("div");
        empty.className = "orders-empty";

        const icon = document.createElement("i");
        icon.className = "fa-solid fa-lock";

        const title = document.createElement("h3");
        title.textContent = "Your Requests Are Private";

        const description = document.createElement("p");
        description.textContent = "Enter your tracking ID above and select Track to view the matching printing order.";

        empty.append(icon, title, description);
        ordersList.appendChild(empty);
        return;
    }

    const matchingOrder = printingOrders.find(function(order) {
        return order.trackingId &&
            order.trackingId.toLowerCase() === activeOrderSearch.toLowerCase();
    });

    if (!matchingOrder) {
        const empty = document.createElement("div");
        empty.className = "orders-empty";

        const icon = document.createElement("i");
        icon.className = "fa-solid fa-magnifying-glass";

        const title = document.createElement("h3");
        title.textContent = "No Matching Order Found";

        const description = document.createElement("p");
        description.textContent = "Check the tracking ID and try again.";

        empty.append(icon, title, description);
        ordersList.appendChild(empty);
        return;
    }

    ordersList.appendChild(createOrderCard(matchingOrder));
}

/* ==========================================
   ADVANCE ORDER STATUS
========================================== */

function advanceOrderStatus(orderId) {

    const order = printingOrders.find(function(item) {
        return item.id === orderId;
    });

    if (!order || !isOrderOwnedByCurrentUser(order)) return;

    if (order.statusIndex >= ORDER_STATUSES.length - 1) {
        return;
    }

    const previousStatus =
        ORDER_STATUSES[order.statusIndex];

    order.statusIndex++;

    const newStatus =
        ORDER_STATUSES[order.statusIndex];

    const updateTime = new Date();

    if (!Array.isArray(order.statusHistory)) {
        order.statusHistory = [];
    }

    order.statusHistory.push({
        status: newStatus,
        timestamp: updateTime
    });

    recordActivity(
        "Printing Order Updated",
        order.trackingId + " changed from " +
        previousStatus + " to " + newStatus + ".",
        "fa-solid fa-truck-fast"
    );

    displayOrders();
    displayCostOrderHistory();

    refreshQrOrderDropdown();
    renderQrPass(order.id);
}


/* ==========================================
   DELETE ORDER
========================================== */

function deleteOrder(orderId) {

    const order = printingOrders.find(function(item) {
        return item.id === orderId;
    });

    if (!order || !isOrderOwnedByCurrentUser(order)) return;

    const confirmed = confirm(
        "Are you sure you want to remove order " +
        order.trackingId +
        " from this demo dashboard?"
    );

    if (!confirmed) return;

    printingOrders = printingOrders.filter(function(item) {
        return item.id !== orderId;
    });

    recordActivity(
        "Printing Order Removed",
        "Demo order " + order.trackingId +
        " was removed from the dashboard.",
        "fa-solid fa-trash"
    );

    displayOrders();
    displayCostOrderHistory();
    refreshQrOrderDropdown();

    if (selectedQrOrderId === orderId) {
        selectedQrOrderId = null;
        clearQrPass();
    }

    updateCostEstimatorSummary();
}


/* ==========================================
   ORDER SEARCH
========================================== */

function searchOrder() {

    if (!orderSearchInput || !orderSearchMessage) return;

    const searchValue = orderSearchInput.value.trim();

    orderSearchMessage.style.color = "";

    if (!searchValue) {

        orderSearchMessage.textContent =
            "Please enter a tracking ID.";

        return;
    }

    activeOrderSearch = searchValue.toUpperCase();

    const matchingOrder = printingOrders.find(function(order) {

        return order.trackingId.toLowerCase() ===
            activeOrderSearch.toLowerCase();
    });

    if (!matchingOrder) {

        orderSearchMessage.textContent =
            "No order found with this tracking ID.";

        orderSearchMessage.style.color = "#dc3545";

        displayOrders();
        return;
    }

    orderSearchMessage.textContent = isOrderOwnedByCurrentUser(matchingOrder) ?
        "Your order was found successfully." :
        "Tracking ID matched. This order is displayed for tracking only.";

    orderSearchMessage.style.color = "#16834b";

    displayOrders();
    showFeature("liveOrderSection");

    const matchingCard =
        document.getElementById("order-" + matchingOrder.id);

    if (matchingCard) {

        matchingCard.scrollIntoView({
            behavior: "smooth",
            block: "center"
        });
    }
}

function clearOrderSearch() {

    activeOrderSearch = "";

    if (orderSearchInput) {
        orderSearchInput.value = "";
    }

    if (orderSearchMessage) {
        orderSearchMessage.textContent = "";
        orderSearchMessage.style.color = "";
    }

    displayOrders();
}


/* ==========================================
   FEEDBACK
========================================== */

const feedbackForm = document.getElementById("feedbackForm");
const feedbackList = document.getElementById("feedbackList");
const feedbackCount = document.getElementById("feedbackCount");
const feedbackStatus = document.getElementById("feedbackMessageStatus");

const submittedFeedback = [];

function renderSubmittedFeedback() {

    if (!feedbackList || !feedbackCount) return;

    feedbackCount.textContent =
        submittedFeedback.length +
        (submittedFeedback.length === 1 ? " Response" : " Responses");

    if (!submittedFeedback.length) {

        feedbackList.innerHTML = `
            <div class="orders-empty">
                <i class="fa-solid fa-comments"></i>
                <h3>No Feedback Yet</h3>
                <p>Your submitted feedback will appear here.</p>
            </div>
        `;

        return;
    }

    feedbackList.innerHTML = "";

    submittedFeedback.forEach(function(item) {

        const entry = document.createElement("article");
        entry.className = "feedback-entry";

        const top = document.createElement("div");
        top.className = "feedback-entry-top";

        const category = document.createElement("strong");
        category.textContent = item.category;

        const rating = document.createElement("small");
        rating.textContent = "Rating: " + item.rating + "/5";

        const message = document.createElement("p");
        message.textContent = item.message;

        const date = document.createElement("small");
        date.textContent = item.date;
        date.style.display = "block";
        date.style.marginTop = "9px";

        top.append(category, rating);
        entry.append(top, message, date);

        feedbackList.appendChild(entry);
    });
}

if (feedbackForm) {

    feedbackForm.addEventListener("submit", function(event) {

        event.preventDefault();

        const category = document.getElementById("feedbackCategory");
        const rating = document.getElementById("feedbackRating");
        const message = document.getElementById("feedbackMessage");

        if (!category || !rating || !message) return;

        const feedbackText = message.value.trim();

        if (!category.value || !rating.value || !feedbackText) {

            if (feedbackStatus) {
                feedbackStatus.textContent =
                    "Please complete all feedback fields.";
            }

            return;
        }

        submittedFeedback.unshift({
            category: category.value,
            rating: rating.value,
            message: feedbackText,
            date: new Date().toLocaleString("en-IN")
        });

        renderSubmittedFeedback();

        recordActivity(
            "Feedback Submitted",
            "Your feedback about " + category.value +
            " was submitted in this session.",
            "fa-solid fa-comment-dots"
        );

        feedbackForm.reset();

        if (feedbackStatus) {
            feedbackStatus.textContent =
                "Thank you! Your feedback has been recorded for this session.";
        }
    });
}


/* ==========================================
   QR COLLECTION PASS
========================================== */

function refreshQrOrderDropdown() {

    const select = document.getElementById("qrOrderSelect");

    if (!select) return;

    const previous = selectedQrOrderId || select.value;

    select.innerHTML = "";

    const placeholder = document.createElement("option");

    placeholder.value = "";

    placeholder.textContent = printingOrders.length ?
        "Select a printing order" :
        "No orders available yet";

    select.appendChild(placeholder);

    printingOrders.forEach(function(order) {

        const option = document.createElement("option");

        option.value = order.id;

        option.textContent =
            order.trackingId + " — " + order.documentName;

        select.appendChild(option);
    });

    if (printingOrders.some(function(order) {
            return order.id === previous;
        })) {

        select.value = previous;
        selectedQrOrderId = previous;

    } else {

        select.value = "";

        selectedQrOrderId = null;

        clearQrPass();
    }
}

function clearQrPass() {

    const container = document.getElementById("qrCodeContainer");

    if (container) {

        container.innerHTML = `
            <div class="qr-placeholder">
                <i class="fa-solid fa-qrcode"></i>
                <p>Your QR code will appear here</p>
            </div>
        `;
    }

    [
        "qrPassTrackingId",
        "qrPassCollectionCode",
        "qrPassDocument",
        "qrPassStudent",
        "qrPassRoll",
        "qrPassTotal",
        "qrPassStatus"
    ].forEach(function(id) {

        const element = document.getElementById(id);

        if (element) {
            element.textContent =
                id === "qrPassTrackingId" ?
                "No order selected" :
                "—";
        }
    });

    [
        "printQrPassButton",
        "downloadQrPassButton"
    ].forEach(function(id) {

        const button = document.getElementById(id);

        if (button) {
            button.disabled = true;
        }
    });
}

function renderQrPass(orderId) {

    const order = printingOrders.find(function(item) {
        return item.id === orderId;
    });

    if (!order) {
        clearQrPass();
        return;
    }

    selectedQrOrderId = order.id;

    // Keep older in-memory orders compatible with the collection-code feature.
    if (!order.collectionCode) {
        order.collectionCode = generateUniqueCollectionCode();
    }

    const values = {

        qrPassTrackingId: order.trackingId,
        qrPassCollectionCode: order.collectionCode,
        qrPassDocument: order.documentName,
        qrPassStudent: order.studentName,
        qrPassRoll: order.rollNumber || "Not provided",

        qrPassTotal: order.pricePending ?
            "To be confirmed" : formatCurrency(order.estimatedCost),

        qrPassStatus: ORDER_STATUSES[order.statusIndex]
    };

    Object.keys(values).forEach(function(id) {

        const element = document.getElementById(id);

        if (element) {
            element.textContent = values[id];
        }
    });

    const payload = JSON.stringify({

        app: "Automation for Amenities - DEMO",
        trackingId: order.trackingId,
        collectionCode: order.collectionCode,
        student: order.studentName,
        rollNumber: order.rollNumber,
        document: order.documentName,
        copies: order.copies,
        pages: order.pages,
        selectedPages: order.selectedPages || [],
        pageSelection: order.pageSelection || "All pages",
        estimatedCost: order.estimatedCost,
        status: ORDER_STATUSES[order.statusIndex],
        createdAt: new Date(order.createdAt).toISOString(),

        note: "Frontend demonstration only; verify order in dashboard."
    });

    const container = document.getElementById("qrCodeContainer");

    if (container) {

        container.innerHTML = "";

        if (window.QRCode) {

            new QRCode(container, {
                text: payload,
                width: 190,
                height: 190,
                correctLevel: QRCode.CorrectLevel.M
            });

        } else {

            container.innerHTML = `
                <div class="qr-placeholder">
                    <i class="fa-solid fa-triangle-exclamation"></i>
                    <p>QR library unavailable. Check your internet connection and reload.</p>
                </div>
            `;
        }
    }

    [
        "printQrPassButton",
        "downloadQrPassButton"
    ].forEach(function(id) {

        const button = document.getElementById(id);

        if (button) {
            button.disabled = !window.QRCode;
        }
    });
}


/* ==========================================
   PRINT QR COLLECTION PASS
========================================== */

function printQrPass() {

    const order = printingOrders.find(function(item) {
        return item.id === selectedQrOrderId;
    });

    if (!order) return;

    const qrCanvas =
        document.querySelector("#qrCodeContainer canvas");

    const qrImage =
        document.querySelector("#qrCodeContainer img");

    const imageUrl = qrCanvas ?
        qrCanvas.toDataURL("image/png") :
        (qrImage ? qrImage.src : "");

    if (!imageUrl) {
        alert("QR code is not ready yet.");
        return;
    }

    const win = window.open("", "_blank", "width=600,height=750");

    if (!win) {
        alert("Please allow pop-ups to print your collection pass.");
        return;
    }

    win.document.write(`
        <!doctype html>
        <html>
        <head>
            <title>Collection Pass ${escapeHTML(order.trackingId)}</title>

            <style>
                body {
                    font-family: Arial, sans-serif;
                    text-align: center;
                    padding: 28px;
                    color: #071a36;
                }

                img {
                    width: 230px;
                    height: 230px;
                }

                h1 {
                    font-size: 22px;
                }

                .details {
                    margin: 20px auto;
                    max-width: 400px;
                    text-align: left;
                    line-height: 1.8;
                }

                .note {
                    font-size: 12px;
                    color: #666;
                }
            </style>
        </head>

        <body>

            <h1>Automation for Amenities</h1>
            <h2>QR Collection Pass - Demo</h2>

            <img src="${imageUrl}" alt="QR Code">

            <div class="details">

                <b>Tracking ID:</b> ${escapeHTML(order.trackingId)}<br>

                <b>Unique Collection Code:</b> ${escapeHTML(order.collectionCode || "Not available")}<br>

                <b>Student:</b> ${escapeHTML(order.studentName)}<br>

                <b>Document:</b> ${escapeHTML(order.documentName)}<br>

                <b>Estimated total:</b> ${
                    order.pricePending
                        ? "To be confirmed"
                        : formatCurrency(order.estimatedCost)
                }<br>

                <b>Status:</b> ${escapeHTML(ORDER_STATUSES[order.statusIndex])}

            </div>

            <p class="note">
                Frontend demonstration only.
                Not a payment receipt or verified collection token.
            </p>

            <script>
                window.onload = function() {
                    window.print();
                };
            <\/script>

        </body>
        </html>
    `);

    win.document.close();

    recordActivity(
        "QR Collection Pass Printed",
        "Demo pass for " + order.trackingId + " was sent to print.",
        "fa-solid fa-qrcode"
    );
}


/* ==========================================
   DOWNLOAD QR CODE
========================================== */

function downloadQrPass() {

    const order = printingOrders.find(function(item) {
        return item.id === selectedQrOrderId;
    });

    if (!order) return;

    if (!order.collectionCode) {
        order.collectionCode = generateUniqueCollectionCode();
    }

    const qrCanvas =
        document.querySelector("#qrCodeContainer canvas");

    const qrImage =
        document.querySelector("#qrCodeContainer img");

    const qrSource = qrCanvas || qrImage;

    if (!qrSource) {
        alert("QR code is not ready yet.");
        return;
    }

    const output = document.createElement("canvas");
    output.width = 600;
    output.height = 760;

    const context = output.getContext("2d");

    function drawPass() {

        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, output.width, output.height);

        context.textAlign = "center";
        context.fillStyle = "#071a36";
        context.font = "bold 28px Arial";
        context.fillText("AUTOMATION FOR AMENITIES", 300, 55);

        context.font = "bold 22px Arial";
        context.fillText("QR COLLECTION PASS", 300, 95);

        context.drawImage(qrSource, 190, 125, 220, 220);

        context.fillStyle = "#8a6a13";
        context.font = "bold 16px Arial";
        context.fillText("UNIQUE COLLECTION CODE", 300, 390);

        context.fillStyle = "#071a36";
        context.font = "bold 34px Arial";
        context.fillText(order.collectionCode, 300, 440);

        context.font = "16px Arial";
        context.fillStyle = "#333333";
        context.fillText("Tracking ID: " + order.trackingId, 300, 500);
        context.fillText("Student: " + (order.studentName || "Student"), 300, 535);
        context.fillText("Document: " + order.documentName, 300, 570);
        context.fillText(
            "Estimated total: " + (order.pricePending ? "To be confirmed" : formatCurrency(order.estimatedCost)),
            300,
            605
        );
        context.fillText("Status: " + ORDER_STATUSES[order.statusIndex], 300, 640);

        context.font = "12px Arial";
        context.fillStyle = "#666666";
        context.fillText("Frontend demo pass — verify order in dashboard.", 300, 700);

        const link = document.createElement("a");
        link.href = output.toDataURL("image/png");
        link.download = "Collection-Pass-" + order.trackingId + ".png";
        document.body.appendChild(link);
        link.click();
        link.remove();

        recordActivity(
            "QR Collection Pass Downloaded",
            "QR code and unique collection code for " + order.trackingId + " were downloaded.",
            "fa-solid fa-download"
        );
    }

    if (qrImage && !qrImage.complete) {
        qrImage.onload = drawPass;
        qrImage.onerror = function() {
            alert("Unable to load the QR image. Please try again.");
        };
    } else {
        drawPass();
    }
}


/* ==========================================
   CAMPUS FILE SHARING
========================================== */

function setupCampusFileSharing() {

    const form = document.getElementById("campusShareForm");

    if (form) {

        form.addEventListener("submit", function(event) {

            event.preventDefault();

            const input = document.getElementById("campusFileInput");

            const file = input && input.files ?
                input.files[0] :
                null;

            if (!file) {
                alert("Please choose a file to share.");
                return;
            }

            const error = validateVaultFile(file);

            if (error) {
                alert(error);
                return;
            }

            const titleInput =
                document.getElementById("campusFileTitle");

            const subjectInput =
                document.getElementById("campusFileSubject");

            const descriptionInput =
                document.getElementById("campusFileDescription");

            const title =
                titleInput && titleInput.value.trim() ?
                titleInput.value.trim() :
                file.name;

            const subject =
                subjectInput ? subjectInput.value : "";

            const description =
                descriptionInput ?
                descriptionInput.value.trim() :
                "";

            const record = {

                id: generateFileId(),

                name: file.name,
                title: title,
                subject: subject,
                description: description,

                size: file.size,
                file: file,

                url: URL.createObjectURL(file),

                uploader: (document.getElementById("resul_log") || {}).textContent ||
                    "Student",

                roll: (document.getElementById("resul_log1") || {}).textContent ||
                    "",

                createdAt: Date.now(),
                expiryTime: Date.now() + VAULT_DURATION
            };

            campusSharedFiles.unshift(record);

            recordActivity(
                "File Shared to Campus Library",
                title + " was added to the local campus sharing demo.",
                "fa-solid fa-share-nodes"
            );

            form.reset();

            renderCampusFiles();
        });
    }

    const search = document.getElementById("campusFileSearch");

    const filter = document.getElementById("campusSubjectFilter");

    if (search) {
        search.addEventListener("input", renderCampusFiles);
    }

    if (filter) {
        filter.addEventListener("change", renderCampusFiles);
    }
}


/* ==========================================
   REMOVE EXPIRED CAMPUS FILES
========================================== */

function removeExpiredCampusFiles() {

    const now = Date.now();

    const expired = campusSharedFiles.filter(function(file) {
        return file.expiryTime <= now;
    });

    expired.forEach(function(file) {

        if (file.url) {
            URL.revokeObjectURL(file.url);
        }

        recordActivity(
            "Campus Shared File Expired",
            file.name + " expired after 3 hours.",
            "fa-solid fa-hourglass-end"
        );
    });

    campusSharedFiles = campusSharedFiles.filter(function(file) {
        return file.expiryTime > now;
    });
}


/* ==========================================
   DISPLAY CAMPUS FILES
========================================== */

function renderCampusFiles() {

    const list = document.getElementById("campusFileList");
    const count = document.getElementById("campusFileCount");

    if (!list || !count) return;

    removeExpiredCampusFiles();

    const query =
        (document.getElementById("campusFileSearch") || {}).value
        ?.trim()
        .toLowerCase() || "";

    const category =
        (document.getElementById("campusSubjectFilter") || {}).value ||
        "All";

    const filtered = campusSharedFiles.filter(function(file) {

        return (
            (category === "All" || file.subject === category) && [
                file.name,
                file.title,
                file.subject,
                file.description,
                file.uploader
            ].join(" ").toLowerCase().includes(query)
        );
    });

    count.textContent =
        campusSharedFiles.length +
        (campusSharedFiles.length === 1 ? " file" : " files");

    if (!filtered.length) {

        list.innerHTML = `
            <div class="orders-empty">
                <i class="fa-solid fa-folder-open"></i>
                <h3>No matching files</h3>
                <p>Try another search or add a new file.</p>
            </div>
        `;

        return;
    }

    list.innerHTML = "";

    filtered.forEach(function(file) {

        const card = document.createElement("article");
        card.className = "campus-file-item";

        const icon = document.createElement("div");
        icon.className = "campus-file-icon";

        const iconEl = document.createElement("i");

        const ext = file.name.split(".").pop().toLowerCase();

        iconEl.className =
            ext === "pdf" ?
            "fa-solid fa-file-pdf" :
            (
                ["png", "jpg", "jpeg", "gif", "webp"].includes(ext) ?
                "fa-solid fa-file-image" :
                "fa-solid fa-file-lines"
            );

        icon.appendChild(iconEl);

        const info = document.createElement("div");
        info.className = "campus-file-info";

        const title = document.createElement("h3");
        title.textContent = file.title;

        const meta = document.createElement("p");

        meta.textContent =
            file.subject + " • " +
            formatFileSize(file.size) +
            " • Shared by " + file.uploader;

        const description = document.createElement("small");
        description.textContent = file.description || file.name;

        const expiry = document.createElement("small");
        expiry.className = "campus-expiry";

        expiry.textContent =
            "Available for " +
            formatRemainingTime(file.expiryTime - Date.now());

        info.append(title, meta, description, expiry);

        const actions = document.createElement("div");
        actions.className = "campus-file-actions";

        const view = document.createElement("a");

        view.href = file.url;
        view.target = "_blank";
        view.rel = "noopener";
        view.className = "vault-download";
        view.title = "View shared file";

        view.setAttribute(
            "aria-label",
            "View " + file.name
        );

        view.innerHTML = '<i class="fa-solid fa-eye"></i>';

        const orderButton = document.createElement("button");

        orderButton.type = "button";
        orderButton.className = "campus-place-order-btn";

        orderButton.innerHTML =
            '<i class="fa-solid fa-print"></i><span>Place This to Order</span>';

        orderButton.addEventListener("click", function() {
            placeCampusFileIntoOrder(file.id);
        });

        actions.append(view, orderButton);

        card.append(icon, info, actions);

        list.appendChild(card);
    });
}


/* ==========================================
   PLACE CAMPUS FILE INTO PRINTING ORDER
========================================== */

function placeCampusFileIntoOrder(sharedFileId) {

    const sharedFile = campusSharedFiles.find(function(item) {

        return item.id === sharedFileId &&
            item.expiryTime > Date.now();
    });

    if (!sharedFile || !sharedFile.file) {

        alert(
            "This shared file is no longer available. Please refresh the Campus Library."
        );

        return;
    }

    const added = addFileToVault(
        sharedFile.file,
        "Campus File Sharing"
    );

    if (!added) return;

    const vaultFile = vaultFiles[vaultFiles.length - 1];

    refreshOrderVaultDropdown();

    if (orderVaultFile) {

        orderVaultFile.value = vaultFile.id;

        orderVaultFile.dispatchEvent(
            new Event("change", {
                bubbles: true
            })
        );
    }

    recordActivity(
        "Campus File Sent to Printing Order",
        sharedFile.name +
        " was transferred from Campus File Sharing to Live Order Tracking.",
        "fa-solid fa-print"
    );

    showFeature("liveOrderTrackingSection");

    showOrderVaultMessage(
        sharedFile.name +
        " is selected and ready for your printing options.",
        "success"
    );
}



/* ==========================================
   QR PASS CONTROLS
========================================== */

function setupQrPassControls() {

    const select = document.getElementById("qrOrderSelect");

    if (select) {
        select.addEventListener("change", function() {

            if (!select.value) {
                selectedQrOrderId = null;
                clearQrPass();
                return;
            }

            renderQrPass(select.value);
        });
    }

    const printButton =
        document.getElementById("printQrPassButton");

    if (printButton) {
        printButton.addEventListener("click", printQrPass);
    }

    const downloadButton =
        document.getElementById("downloadQrPassButton");

    if (downloadButton) {
        downloadButton.addEventListener("click", downloadQrPass);
    }

    const qrTrackButton = document.getElementById("qrTrackOrderButton");
    const qrTrackInput = document.getElementById("qrTrackingIdInput");
    const qrTrackMessage = document.getElementById("qrTrackMessage");
    if (qrTrackButton && qrTrackInput) {
        qrTrackButton.addEventListener("click", function() {
            const trackingId = qrTrackInput.value.trim();
            if (!trackingId) {
                if (qrTrackMessage) qrTrackMessage.textContent = "Please enter your tracking ID.";
                qrTrackInput.focus();
                return;
            }
            if (orderSearchInput) orderSearchInput.value = trackingId;
            activeOrderSearch = trackingId.toUpperCase();
            if (orderSearchMessage) orderSearchMessage.textContent = "";
            displayOrders();
            const match = printingOrders.some(order => order.trackingId && order.trackingId.toUpperCase() === activeOrderSearch);
            if (match) {
                if (qrTrackMessage) qrTrackMessage.textContent = "Tracking ID found. Opening Live Order...";
                showFeature("liveOrderSection");
                searchOrder();
            } else {
                if (qrTrackMessage) qrTrackMessage.textContent = "No order found with that tracking ID. Please check and try again.";
                if (orderSearchMessage) orderSearchMessage.textContent = "No order found with this tracking ID.";
            }
        });
        qrTrackInput.addEventListener("keydown", function(event) {
            if (event.key === "Enter") {
                event.preventDefault();
                qrTrackButton.click();
            }
        });
    }
}


/* ==========================================
   DASHBOARD INITIALIZATION
========================================== */

function initializeDashboard() {

    createCostEstimatorInterface();
    setupCampusFileSharing();
    setupQrPassControls();
    displayVaultFiles();
    refreshOrderVaultDropdown();
    updateSelectedOrderFileInfo();
    displayRecentActivities();
    displayOrders();
    displayCostOrderHistory();
    refreshQrOrderDropdown();
    renderCampusFiles();
    startVaultTimer();
    updateThemeButton();
    updateEstimateDisplay();
    renderDashboardEstimate();
    updateCostEstimatorSummary();
}


/* ==========================================
   START DASHBOARD
========================================== */

if (document.readyState === "loading") {

    document.addEventListener(
        "DOMContentLoaded",
        initializeDashboard
    );

} else {

    initializeDashboard();
}
