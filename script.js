document.addEventListener("DOMContentLoaded", function() {

    // PAGE ELEMENTS

    const loginPage = document.getElementById("loginPage");
    const dashboardPage = document.getElementById("dashboardPage");

    const loginForm = document.getElementById("loginForm");
    const adminUsername = document.getElementById("adminUsername");

    const adminName = document.getElementById("adminName");
    const logoutBtn = document.getElementById("logoutBtn");

    const menuToggle = document.getElementById("menuToggle");
    const navigationMenu = document.getElementById("navigationMenu");

    const menuLinks = document.querySelectorAll(".menu-link[data-page]");

    const codeForm = document.getElementById("codeForm");
    const uniqueCode = document.getElementById("uniqueCode");

    const startScanBtn = document.getElementById("startScanBtn");
    const stopScanBtn = document.getElementById("stopScanBtn");

    const orderResult = document.getElementById("orderResult");
    const orderDetails = document.getElementById("orderDetails");
    const orderStatus = document.getElementById("orderStatus");
    const collectBtn = document.getElementById("collectBtn");

    const ordersTable = document.getElementById("ordersTable");

    const totalCount = document.getElementById("totalCount");
    const pendingCount = document.getElementById("pendingCount");
    const collectedCount = document.getElementById("collectedCount");


    // SEPARATE PAGE SECTIONS

    const pageSections = document.querySelectorAll(".page-section");


    // ORDER DATA

    let orders = JSON.parse(
        localStorage.getItem("amenitiesAdminOrdersV2") || "[]"
    );

    let currentOrder = null;
    let html5QrCode = null;
    let scannerRunning = false;
    let scanLocked = false;


    // SAVE ORDER DATA

    function saveOrders() {

        localStorage.setItem(
            "amenitiesAdminOrdersV2",
            JSON.stringify(orders)
        );

    }


    // OPEN AND CLOSE HAMBURGER MENU

    function closeMenu() {

        navigationMenu.classList.add("hidden");

        menuToggle.classList.remove("open");

        menuToggle.setAttribute("aria-expanded", "false");

    }


    menuToggle.addEventListener("click", function() {

        const isOpen = !navigationMenu.classList.contains("hidden");

        if (isOpen) {

            closeMenu();

        } else {

            navigationMenu.classList.remove("hidden");

            menuToggle.classList.add("open");

            menuToggle.setAttribute("aria-expanded", "true");

        }

    });


    // CLOSE MENU WHEN CLICKING OUTSIDE

    document.addEventListener("click", function(event) {

        if (
            !menuToggle.contains(event.target) &&
            !navigationMenu.contains(event.target)
        ) {

            closeMenu();

        }

    });


    // SWITCH BETWEEN SEPARATE SECTIONS

    function showSection(sectionId) {

        pageSections.forEach(function(section) {

            section.classList.add("hidden");

        });


        const selectedSection = document.getElementById(sectionId);

        if (!selectedSection) return;

        selectedSection.classList.remove("hidden");


        menuLinks.forEach(function(link) {

            link.classList.toggle(
                "active",
                link.dataset.page === sectionId
            );

        });


        closeMenu();

        window.scrollTo({
            top: 0,
            behavior: "smooth"
        });

        if (sectionId !== "verificationSection") {
            orderResult.classList.add("hidden");
        }

        if (sectionId === "recentOrdersSection") {
            displayOrders();
        }

        if (sectionId === "dashboardSection") {
            updateDashboard();
        }

    }


    // NAVIGATION BUTTONS

    menuLinks.forEach(function(link) {

        link.addEventListener("click", async function() {

            const sectionId = link.dataset.page;

            if (
                sectionId !== "verificationSection" &&
                scannerRunning
            ) {
                await stopScanner();
            }

            showSection(sectionId);

        });

    });


    // LOGIN

    loginForm.addEventListener("submit", function(event) {

        event.preventDefault();

        const username = adminUsername.value.trim();

        if (!username) {

            alert("Please enter an admin username.");

            return;

        }

        sessionStorage.setItem("amenitiesAdminName", username);

        showDashboard(username);

    });


    // SHOW ADMIN APPLICATION

    function showDashboard(username) {

        loginPage.classList.add("hidden");

        dashboardPage.classList.remove("hidden");

        adminName.textContent = username.toUpperCase();

        updateDashboard();

        showSection("dashboardSection");

    }


    // RESTORE LOGIN SESSION

    const savedAdmin = sessionStorage.getItem("amenitiesAdminName");

    if (savedAdmin) {

        showDashboard(savedAdmin);

    }


    // LOGOUT

    logoutBtn.addEventListener("click", async function() {

        await stopScanner();

        sessionStorage.removeItem("amenitiesAdminName");

        closeMenu();

        dashboardPage.classList.add("hidden");

        loginPage.classList.remove("hidden");

        adminUsername.value = "";

        uniqueCode.value = "";

        currentOrder = null;

        orderResult.classList.add("hidden");

    });


    // DASHBOARD STATISTICS

    function updateDashboard() {

        const total = orders.length;

        const collected = orders.filter(function(order) {

            return order.status === "Collected";

        }).length;

        const pending = total - collected;

        totalCount.textContent = total;

        pendingCount.textContent = pending;

        collectedCount.textContent = collected;

        displayOrders();

    }


    // DISPLAY RECENT ORDERS

    function displayOrders() {

        ordersTable.innerHTML = "";

        if (orders.length === 0) {

            const row = document.createElement("tr");

            const cell = document.createElement("td");

            cell.colSpan = 4;

            cell.className = "empty-message";

            cell.textContent = "No orders available yet.";

            row.appendChild(cell);

            ordersTable.appendChild(row);

            return;

        }


        orders.slice().reverse().forEach(function(order) {

            const row = document.createElement("tr");

            const values = [
                order.code || "-",
                order.student || "-",
                order.department || "-"
            ];

            values.forEach(function(value) {

                const cell = document.createElement("td");

                cell.textContent = value;

                row.appendChild(cell);

            });


            const statusCell = document.createElement("td");

            const status = document.createElement("span");

            status.className = "table-status";

            if (order.status === "Collected") {

                status.classList.add("collected");

            }

            status.textContent = order.status || "Pending";

            statusCell.appendChild(status);

            row.appendChild(statusCell);

            ordersTable.appendChild(row);

        });

    }


    // VERIFY UNIQUE CODE

    function verifyOrder(code) {

        const enteredCode = String(code).trim().toUpperCase();

        if (!enteredCode) {

            alert("Please enter a valid order code.");

            return;

        }


        const foundOrder = orders.find(function(order) {

            return String(order.code).trim().toUpperCase() === enteredCode;

        });


        if (!foundOrder) {

            currentOrder = null;

            orderResult.classList.add("hidden");

            alert("Order not found. Please check the unique code.");

            return;

        }


        currentOrder = foundOrder;

        displayOrderDetails(foundOrder);

    }


    // MANUAL VERIFICATION

    codeForm.addEventListener("submit", function(event) {

        event.preventDefault();

        verifyOrder(uniqueCode.value);

    });


    // START QR SCANNER

    startScanBtn.addEventListener("click", async function() {

        if (scannerRunning) return;

        if (!window.Html5Qrcode) {

            alert("QR scanner library could not be loaded.");

            return;

        }

        try {

            if (!html5QrCode) {

                html5QrCode = new Html5Qrcode("qr-reader");

            }

            const cameras = await Html5Qrcode.getCameras();

            if (!cameras || cameras.length === 0) {

                alert("No camera detected.");

                return;

            }


            scanLocked = false;

            await html5QrCode.start(

                cameras[0].id,

                {
                    fps: 10,
                    qrbox: {
                        width: 220,
                        height: 220
                    }
                },

                async function(decodedText) {

                        if (scanLocked) return;

                        scanLocked = true;

                        uniqueCode.value = decodedText.trim();

                        await stopScanner();

                        verifyOrder(decodedText);

                    },

                    function() {
                        // Ignore continuous scanning errors.
                    }

            );

            scannerRunning = true;

        } catch (error) {

            console.error("Scanner error:", error);

            alert(
                "Unable to start camera. Allow camera permission and use HTTPS or localhost."
            );

        }

    });


    // STOP QR SCANNER

    async function stopScanner() {

        if (!html5QrCode || !scannerRunning) return;

        try {

            await html5QrCode.stop();

            scannerRunning = false;

        } catch (error) {

            console.error("Scanner stop error:", error);

            scannerRunning = false;

        }

    }


    stopScanBtn.addEventListener("click", stopScanner);


    // DISPLAY VERIFIED ORDER DETAILS

    function displayOrderDetails(order) {

        orderResult.classList.remove("hidden");

        orderDetails.innerHTML = "";

        const details = [

            ["Order Code", order.code],
            ["Student Name", order.student],
            ["Roll Number", order.rollNumber],
            ["Department", order.department],
            ["Order Date", order.date],
            ["Printing Pages", order.pages],
            ["Orientation", order.orientation],
            ["Printing Sides", order.sides],
            ["Amount", order.amount],
            ["Collection Status", order.status]

        ];


        details.forEach(function(item) {

            if (
                item[1] === undefined ||
                item[1] === null ||
                item[1] === ""
            ) {
                return;
            }


            const detail = document.createElement("div");

            detail.className = "detail-item";

            const label = document.createElement("span");

            label.textContent = item[0];

            const value = document.createElement("strong");

            value.textContent = item[1];

            detail.appendChild(label);

            detail.appendChild(value);

            orderDetails.appendChild(detail);

        });


        if (order.status === "Collected") {

            orderStatus.textContent = "COLLECTED";

            orderStatus.classList.add("collected");

            collectBtn.disabled = true;

            collectBtn.innerHTML = "ALREADY COLLECTED";

        } else {

            orderStatus.textContent = "PENDING";

            orderStatus.classList.remove("collected");

            collectBtn.disabled = false;

            collectBtn.innerHTML = `
                <i class="fas fa-check-circle"></i>
                MARK AS COLLECTED
            `;

        }

        orderResult.scrollIntoView({
            behavior: "smooth",
            block: "center"
        });

    }


    // MARK ORDER AS COLLECTED

    collectBtn.addEventListener("click", function() {

        if (!currentOrder) return;

        if (currentOrder.status === "Collected") {

            alert("This order has already been collected.");

            return;

        }


        const confirmation = confirm(
            "Are you sure you want to mark this order as collected?"
        );

        if (!confirmation) return;


        currentOrder.status = "Collected";

        saveOrders();

        updateDashboard();

        displayOrderDetails(currentOrder);

        alert("Order marked as collected successfully.");

    });


    // INITIAL DATA DISPLAY

    updateDashboard();

});
