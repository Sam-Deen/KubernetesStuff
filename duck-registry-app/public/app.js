const elements = {
    queuedBorn: document.getElementById("queued-born"),
    queuedPickup: document.getElementById("queued-pickup"),
    hatching: document.getElementById("hatching"),
    alive: document.getElementById("alive"),
    hatcheryPods: document.getElementById("hatchery-pods"),
    pickupPods: document.getElementById("pickup-pods"),
    funeralPods: document.getElementById("funeral-pods"),
    pendingFuneral: document.getElementById("pending-funeral"),
    pickingUp: document.getElementById("picking-up"),
    funeral: document.getElementById("funeral"),
    buried: document.getElementById("buried"),
    lastUpdated: document.getElementById("last-updated"),
    hatchSlider: document.getElementById("hatch-count"),
    hatchValue: document.getElementById("hatch-value"),
    hatchButton: document.getElementById("hatch-button"),
    hatchStatus: document.getElementById("hatch-status"),
    autoHatchInterval: document.getElementById("auto-hatch-interval"),
    autoHatchIntervalValue: document.getElementById("auto-hatch-interval-value"),
    autoHatchBatch: document.getElementById("auto-hatch-batch"),
    autoHatchBatchValue: document.getElementById("auto-hatch-batch-value"),
    autoHatchToggle: document.getElementById("auto-hatch-toggle"),
    autoHatchStatus: document.getElementById("auto-hatch-status"),
    podChart: document.getElementById("pod-chart"),
    duckChart: document.getElementById("duck-chart"),
    toastToggle: document.getElementById("toast-toggle"),
    toastStack: document.getElementById("toast-stack")
};

const HISTORY_LIMIT = 80;
const TOAST_STORAGE_KEY = "duckRegistryToastsEnabled";

const history = [];
const seenEventIds = new Set();
let eventsPrimed = false;

const podSeries = [
    { key: "hatcheryPods", label: "Hatchery", color: "#d64b2b" },
    { key: "pickupPods", label: "Pickup", color: "#287c7b" },
    { key: "funeralPods", label: "Funeral", color: "#4f5aa8" }
];

const duckSeries = [
    { key: "queuedToBeBorn", label: "Queued", color: "#d64b2b" },
    { key: "hatching", label: "Hatching", color: "#f1a33b" },
    { key: "alive", label: "Alive", color: "#287c7b" },
    { key: "readyForPickup", label: "Ready", color: "#8a6f20" },
    { key: "pickingUp", label: "Pickup", color: "#4f5aa8" },
    { key: "pendingFuneral", label: "Pending funeral", color: "#7f4aa2" },
    { key: "funeral", label: "Funeral", color: "#181818" }
];

function formatValue(value, fallback = "--") {
    if (value === null || value === undefined || Number.isNaN(value)) {
        return fallback;
    }
    return value.toString();
}

function numericValue(value) {
    return Number.isFinite(Number(value)) ? Number(value) : 0;
}

function getEventId(event) {
    return `${event.type}:${event.id}:${event.occurred_at}`;
}

function isToastEnabled() {
    return elements.toastToggle.checked;
}

function setToastEnabled(enabled) {
    elements.toastToggle.checked = enabled;
    localStorage.setItem(TOAST_STORAGE_KEY, enabled ? "true" : "false");
}

function loadToastPreference() {
    const stored = localStorage.getItem(TOAST_STORAGE_KEY);
    setToastEnabled(stored === null ? true : stored === "true");
}

function showToast(message, type) {
    if (!isToastEnabled()) {
        return;
    }

    const toast = document.createElement("div");
    toast.className = `toast toast--${type}`;
    toast.textContent = message;
    elements.toastStack.appendChild(toast);

    window.setTimeout(() => {
        toast.classList.add("toast--leaving");
        toast.addEventListener("transitionend", () => toast.remove(), { once: true });
    }, 4200);
}

function renderEvent(event) {
    if (event.type === "hatched") {
        showToast(`${event.name} was hatched!`, "hatched");
        return;
    }

    if (event.type === "passed") {
        showToast(`${event.name} has sadly passed away.`, "passed");
    }
}

async function loadEvents() {
    try {
        const response = await fetch("/events");
        if (!response.ok) {
            throw new Error("Events request failed");
        }

        const data = await response.json();
        const events = Array.isArray(data.events) ? data.events.slice().reverse() : [];

        for (const event of events) {
            const eventId = getEventId(event);
            if (seenEventIds.has(eventId)) {
                continue;
            }

            seenEventIds.add(eventId);
            if (eventsPrimed) {
                renderEvent(event);
            }
        }

        eventsPrimed = true;
    } catch (error) {
        // Toasts are additive; keep the board usable if event polling misses a beat.
    }
}

function updateStats(data) {
    elements.queuedBorn.textContent = formatValue(data.queuedToBeBorn);
    elements.queuedPickup.textContent = formatValue(data.readyForPickup);
    elements.hatching.textContent = formatValue(data.hatching);
    elements.alive.textContent = formatValue(data.alive);
    elements.pickingUp.textContent = formatValue(data.pickingUp);
    elements.funeral.textContent = formatValue(data.funeral);
    elements.pendingFuneral.textContent = formatValue(data.pendingFuneral);
    elements.buried.textContent = formatValue(data.buried);
    elements.hatcheryPods.textContent =
        data.hatcheryPods === null ? "Unavailable" : formatValue(data.hatcheryPods);
    elements.pickupPods.textContent =
        data.pickupPods === null ? "Unavailable" : formatValue(data.pickupPods);
    elements.funeralPods.textContent =
        data.funeralPods === null ? "Unavailable" : formatValue(data.funeralPods);
    elements.lastUpdated.textContent = `Last updated: ${new Date().toLocaleTimeString()}`;
}

function addHistoryPoint(data) {
    history.push({
        time: new Date(),
        queuedToBeBorn: numericValue(data.queuedToBeBorn),
        hatching: numericValue(data.hatching),
        alive: numericValue(data.alive),
        readyForPickup: numericValue(data.readyForPickup),
        pickingUp: numericValue(data.pickingUp),
        pendingFuneral: numericValue(data.pendingFuneral),
        funeral: numericValue(data.funeral),
        hatcheryPods: numericValue(data.hatcheryPods),
        pickupPods: numericValue(data.pickupPods),
        funeralPods: numericValue(data.funeralPods)
    });

    if (history.length > HISTORY_LIMIT) {
        history.shift();
    }
}

function setupCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const scale = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.floor(rect.width * scale));
    const height = Math.max(1, Math.floor(rect.height * scale));

    if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
    }

    const context = canvas.getContext("2d");
    context.setTransform(scale, 0, 0, scale, 0, 0);
    return { context, width: rect.width, height: rect.height };
}

function drawChart(canvas, series, formatter) {
    if (!canvas) {
        return;
    }

    const { context, width, height } = setupCanvas(canvas);
    const padding = { top: 16, right: 18, bottom: 28, left: 38 };
    const chartWidth = width - padding.left - padding.right;
    const chartHeight = height - padding.top - padding.bottom;
    const maxValue = Math.max(1, ...history.flatMap((point) => series.map((item) => point[item.key])));

    context.clearRect(0, 0, width, height);
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);

    context.strokeStyle = "rgba(23, 21, 21, 0.1)";
    context.lineWidth = 1;
    context.fillStyle = "rgba(23, 21, 21, 0.55)";
    context.font = "12px Space Grotesk, Segoe UI, sans-serif";
    context.textAlign = "right";
    context.textBaseline = "middle";

    for (let i = 0; i <= 4; i += 1) {
        const value = Math.round((maxValue / 4) * i);
        const y = padding.top + chartHeight - (chartHeight * i) / 4;
        context.beginPath();
        context.moveTo(padding.left, y);
        context.lineTo(width - padding.right, y);
        context.stroke();
        context.fillText(formatter(value), padding.left - 8, y);
    }

    if (history.length < 2) {
        context.fillStyle = "rgba(23, 21, 21, 0.45)";
        context.textAlign = "center";
        context.fillText("Collecting data...", width / 2, height / 2);
        return;
    }

    series.forEach((item) => {
        context.strokeStyle = item.color;
        context.lineWidth = 2.5;
        context.beginPath();

        history.forEach((point, index) => {
            const x = padding.left + (chartWidth * index) / (history.length - 1);
            const y = padding.top + chartHeight - (chartHeight * point[item.key]) / maxValue;
            if (index === 0) {
                context.moveTo(x, y);
            } else {
                context.lineTo(x, y);
            }
        });

        context.stroke();
    });

    const first = history[0].time.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const last = history[history.length - 1].time.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    context.fillStyle = "rgba(23, 21, 21, 0.55)";
    context.textAlign = "left";
    context.textBaseline = "alphabetic";
    context.fillText(first, padding.left, height - 8);
    context.textAlign = "right";
    context.fillText(last, width - padding.right, height - 8);
}

function renderCharts() {
    drawChart(elements.podChart, podSeries, (value) => value.toString());
    drawChart(elements.duckChart, duckSeries, (value) => value.toString());
}

async function loadStats() {
    try {
        const response = await fetch("/stats");
        if (!response.ok) {
            throw new Error("Stats request failed");
        }

        const data = await response.json();
        updateStats(data);
        addHistoryPoint(data);
        renderCharts();
    } catch (error) {
        elements.lastUpdated.textContent = "Last updated: failed to load";
    }
}

function updateHatchValue() {
    elements.hatchValue.textContent = elements.hatchSlider.value;
}

async function hatchDucks() {
    const count = Number(elements.hatchSlider.value);
    elements.hatchButton.disabled = true;
    elements.hatchStatus.textContent = `Queuing ${count} ducks...`;

    try {
        const response = await fetch("/requests/batch", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ count })
        });

        if (!response.ok) {
            throw new Error("Batch request failed");
        }

        const data = await response.json();
        elements.hatchStatus.textContent = `Queued ${data.requested} ducks.`;
        await loadStats();
    } catch (error) {
        elements.hatchStatus.textContent = "Failed to queue ducks.";
    } finally {
        elements.hatchButton.disabled = false;
    }
}

function updateAutoHatchSliders() {
    elements.autoHatchIntervalValue.textContent = elements.autoHatchInterval.value;
    elements.autoHatchBatchValue.textContent = elements.autoHatchBatch.value;
}

function setAutoHatchState(enabled) {
    elements.autoHatchToggle.textContent = enabled ? "Disable auto hatch" : "Enable auto hatch";
    elements.autoHatchStatus.textContent = enabled
        ? "Auto hatch is running."
        : "Auto hatch is off.";
}

async function loadAutoHatchSettings() {
    try {
        const response = await fetch("/auto-hatch");
        if (!response.ok) {
            throw new Error("Auto hatch settings request failed");
        }

        const data = await response.json();
        elements.autoHatchInterval.value = data.intervalSeconds;
        elements.autoHatchBatch.value = data.batchSize;
        updateAutoHatchSliders();
        setAutoHatchState(Boolean(data.enabled));
    } catch (error) {
        elements.autoHatchStatus.textContent = "Auto hatch settings unavailable.";
    }
}

async function toggleAutoHatch() {
    const enabled = !elements.autoHatchToggle.textContent.includes("Disable");

    elements.autoHatchToggle.disabled = true;
    try {
        const response = await fetch("/auto-hatch", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                enabled,
                intervalSeconds: Number(elements.autoHatchInterval.value),
                batchSize: Number(elements.autoHatchBatch.value)
            })
        });

        if (!response.ok) {
            throw new Error("Auto hatch update failed");
        }

        const data = await response.json();
        setAutoHatchState(Boolean(data.enabled));
    } catch (error) {
        elements.autoHatchStatus.textContent = "Failed to update auto hatch.";
    } finally {
        elements.autoHatchToggle.disabled = false;
    }
}

loadToastPreference();
loadStats();
loadEvents();
setInterval(loadStats, 3000);
setInterval(loadEvents, 3000);
updateHatchValue();
elements.hatchSlider.addEventListener("input", updateHatchValue);
elements.hatchButton.addEventListener("click", hatchDucks);
updateAutoHatchSliders();
loadAutoHatchSettings();
elements.autoHatchInterval.addEventListener("input", updateAutoHatchSliders);
elements.autoHatchBatch.addEventListener("input", updateAutoHatchSliders);
elements.autoHatchToggle.addEventListener("click", toggleAutoHatch);
elements.toastToggle.addEventListener("change", () => setToastEnabled(elements.toastToggle.checked));
window.addEventListener("resize", renderCharts);
