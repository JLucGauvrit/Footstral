import { forecastSoccerMon, timestralCheckpoint } from "./api.js";
import { bindChartHover, seriesChart } from "./charts.js";

const DATE = "2020-07-11";
const format = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 });
let sensorTime = "12:32:30";

export function mountSoccerMonCardio(panel) {
  panel.innerHTML = `
    <p class="meta">SoccerMon · Team A (Norway) · 11 July 2020. The match clock still has to be aligned with the sensor.</p>
    <form class="cardio-controls">
      <label>Sensor time <input name="sensor_time" type="time" step="1" required></label>
      <button class="btn ghost" type="submit">Compute</button>
    </form>
    <p class="meta" role="status"></p>
    <div class="chart-box"></div>
    <p class="caption"></p>`;
  const form = panel.querySelector("form");
  const status = panel.querySelector("[role='status']");
  const chart = panel.querySelector(".chart-box");
  const summary = panel.querySelector(".caption");
  let active;

  function clearChart() {
    chart.querySelector("svg.chart")?.remove();
    const tip = chart.querySelector(".chart-tip");
    if (tip) tip.hidden = true;
    summary.textContent = "";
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

  async function predict() {
    active?.abort();
    const request = new AbortController();
    active = request;
    const input = form.elements.sensor_time.value;
    sensorTime = input.length === 5 ? `${input}:00` : input;
    clearChart();
    status.textContent = `Computing Timestral-${timestralCheckpoint} for ${sensorTime}…`;
    try {
      const result = await forecastSoccerMon(`${DATE}T${sensorTime}`, request.signal);
      if (panel.isConnected && active === request) render(result);
    } catch (error) {
      if (panel.isConnected && active === request) status.textContent = error.message;
    }
  }

  form.elements.sensor_time.value = sensorTime;
  form.addEventListener("submit", (event) => { event.preventDefault(); void predict(); });
  void predict();
}
