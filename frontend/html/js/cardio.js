import { fetchSoccerMonBounds, forecastSoccerMon, timestralCheckpoint } from "./api.js";
import { bindChartHover, seriesChart } from "./charts.js";

const DATE = "2020-07-11";
const format = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 });
const DEFAULT_TIME = "12:32:30";
let cachedBounds;

function toSeconds(hms) {
  const [h = 0, m = 0, s = 0] = String(hms).split(":").map(Number);
  return h * 3600 + m * 60 + s;
}

function toHMS(total) {
  const sec = Math.max(0, Math.min(86399, Math.round(total)));
  const pad = (v) => String(v).padStart(2, "0");
  return `${pad(Math.floor(sec / 3600))}:${pad(Math.floor((sec % 3600) / 60))}:${pad(sec % 60)}`;
}

async function getBounds() {
  if (cachedBounds === undefined) cachedBounds = await fetchSoccerMonBounds();
  return cachedBounds;
}

export function mountSoccerMonCardio(panel, { minute = 50, totalMinutes = 95 } = {}) {
  panel.innerHTML = `
    <p class="meta">SoccerMon · Team A (Norway) · 11 July 2020 · synced with match clock.</p>
    <form class="cardio-controls">
      <label>Sensor time <input name="sensor_time" type="time" step="1" required></label>
      <button class="btn ghost" type="submit">Compute</button>
      <label class="cardio-sync"><input name="sync" type="checkbox" checked> Sync with clock</label>
    </form>
    <p class="meta" role="status"></p>
    <div class="chart-box"></div>
    <p class="caption"></p>`;
  const form = panel.querySelector("form");
  const timeInput = form.elements.sensor_time;
  const syncInput = form.elements.sync;
  const status = panel.querySelector("[role='status']");
  const chart = panel.querySelector(".chart-box");
  const summary = panel.querySelector(".caption");

  const anchorMin = minute;
  let curMin = minute;
  let bounds = cachedBounds ?? null;
  let sensorTime = DEFAULT_TIME;
  let active = null;
  let want = null;
  let doneKey = null;
  let busy = false;

  function clearChart() {
    chart.querySelector("svg.chart")?.remove();
    const tip = chart.querySelector(".chart-tip");
    if (tip) tip.hidden = true;
    summary.textContent = "";
  }

  function mappedTime(m) {
    if (bounds?.min_time && bounds?.max_time) {
      const minS = toSeconds(bounds.min_time);
      const maxS = toSeconds(bounds.max_time);
      const startS = Math.min(maxS, minS + (maxS - minS >= 600 ? 600 : 60));
      const ratio = Math.max(0, Math.min(1, m / Math.max(1, totalMinutes)));
      return toHMS(startS + ratio * (maxS - startS));
    }
    return toHMS(toSeconds(DEFAULT_TIME) + Math.max(0, m - anchorMin) * 60);
  }

  function render(result) {
    const { history, forecast } = result.series.hr_bpm;
    const observed = history.slice(history.findLastIndex((point) => point.y === null) + 1);
    const values = [...observed.map((point) => point.y), ...forecast.flatMap((point) => [point.q10, point.q90])];
    const yMin = 10 * Math.floor(Math.min(...values) / 10);
    const yMax = Math.max(yMin + 10, 10 * Math.ceil(Math.max(...values) / 10));
    const cutoff = result.sensor_as_of.slice(11, 19);
    const options = {
      width: 640, height: 250, xMin: history[0].x, xMax: result.horizon_s, yMin, yMax,
      history: observed, forecast, nowX: 0, nowLabel: cutoff, unit: " bpm",
      xTicks: [-480, -240, 0, 120, 300], yTicks: [yMin, (yMin + yMax) / 2, yMax],
      xFmt: (x) => `${x > 0 ? "+" : ""}${x / 60} min`, label: "SoccerMon heart rate, measured and forecast five minutes ahead",
    };
    clearChart();
    chart.insertAdjacentHTML("afterbegin", seriesChart(options));
    bindChartHover(chart, options);
    status.textContent = `SoccerMon player · Timestral-${result.checkpoint} at ${cutoff}`;
    const last = forecast.at(-1);
    const measured = result.window.hr_bpm;
    const signal = measured === null ? "HR unavailable for the last window." : `HR measured over the last window: ${format.format(measured)} bpm.`;
    summary.textContent = `${signal} At +5 min, ${format.format(last.q50)} bpm (q10–q90 ${format.format(last.q10)}–${format.format(last.q90)}).`;
  }

  async function pump() {
    if (busy || !want || want.key === doneKey || !panel.isConnected) return;
    const job = want;
    busy = true;
    active?.abort();
    const request = new AbortController();
    active = request;
    if (!doneKey) clearChart();
    status.textContent = `Computing Timestral-${job.checkpoint} for ${job.time}…`;
    try {
      const result = await forecastSoccerMon(`${DATE}T${job.time}`, request.signal);
      if (panel.isConnected && active === request) {
        doneKey = job.key;
        render(result);
      }
    } catch (error) {
      if (error.name !== "AbortError" && panel.isConnected && active === request) {
        doneKey = job.key;
        clearChart();
        status.textContent = error.message;
      }
    } finally {
      busy = false;
      if (panel.isConnected) void pump();
    }
  }

  function queue(time, force = false) {
    sensorTime = time.length === 5 ? `${time}:00` : time;
    if (document.activeElement !== timeInput) timeInput.value = sensorTime;
    const key = `${sensorTime}:${timestralCheckpoint}`;
    if (force) doneKey = null;
    want = { time: sensorTime, checkpoint: timestralCheckpoint, key };
    void pump();
  }

  function sync(nextMinute) {
    curMin = nextMinute;
    if (syncInput.checked) queue(mappedTime(curMin));
    else if (want && want.checkpoint !== timestralCheckpoint) queue(sensorTime);
  }

  timeInput.addEventListener("input", () => {
    syncInput.checked = false;
  });
  syncInput.addEventListener("change", () => {
    if (syncInput.checked) queue(mappedTime(curMin));
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    syncInput.checked = false;
    active?.abort();
    busy = false;
    queue(timeInput.value, true);
  });

  const controller = { sync };
  panel._cardio = controller;

  sensorTime = mappedTime(curMin);
  timeInput.value = sensorTime;
  getBounds().then((b) => {
    bounds = b;
    if (panel.isConnected && syncInput.checked) queue(mappedTime(curMin));
    else if (panel.isConnected && !want) queue(sensorTime);
  });
  return controller;
}
