import {
  refinanceProjection,
  accumulationOnIndividualLoan,
  combinedAccumulation,
  amortizationSchedule,
} from './core.js';

const form = document.getElementById('inputs');
const errorEl = document.getElementById('error');
const summaryEl = document.getElementById('summary');
const tableBody = document.querySelector('#results tbody');
const canvas = document.getElementById('chart');
const diffCanvas = document.getElementById('diffChart');

const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});
const moneyExact = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
});

function readLoan(prefix) {
  const get = (name) => form.elements[prefix + name].value;
  const num = (name) => Number(get(name));
  return {
    label: get('Label'),
    start: num('Start'),
    end: num('End'),
    cost: num('Cost'),
    loanDetails: {
      amount: num('Amount'),
      interestRate: num('Rate') / 100,
      paymentFrequency: num('Frequency'),
      numberOfTerms: num('Terms'),
    },
  };
}

function monthlyPayment(loan) {
  const schedule = amortizationSchedule(loan.loanDetails);
  return schedule.length ? schedule[0].amount : 0;
}

/**
 * First period where cumulative refinance cost drops below cumulative
 * keep-current cost, computed per period. The keep series is extended
 * flat after the current loan ends. Returns null if it never breaks even.
 */
function breakEvenPeriod(currentLoan, refinanceLoan) {
  const keep = accumulationOnIndividualLoan(currentLoan, 1);
  const refi = combinedAccumulation([currentLoan, refinanceLoan], 1);
  const keepTotal = keep.length ? keep[keep.length - 1].amount : 0;
  for (let i = 0; i < refi.length; i++) {
    const keepAt = i < keep.length ? keep[i].amount : keepTotal;
    if (refi[i].amount < keepAt) return i + 1;
  }
  return null;
}

/**
 * Sample a per-period accumulation series every takeNth period, always
 * including the final period so the chart and table reach the true end
 * (e.g. period 430 when takeNth is 12). Returns [{ period, amount }].
 */
function sampledPoints(monthly, takeNth) {
  const points = [];
  monthly.forEach((point, i) => {
    if ((i + 1) % takeNth === 0) points.push({ period: i + 1, amount: point.amount });
  });
  if (monthly.length > 0 && monthly.length % takeNth !== 0) {
    points.push({ period: monthly.length, amount: monthly[monthly.length - 1].amount });
  }
  return points;
}

// Chart state kept for hover redraws.
let chartState = null;

function drawChart(state) {
  chartState = state;
  const { keepMonthly, refiMonthly, refiStart, breakEven, monthsPerPeriod, hoverPeriod } = state;
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);

  const styles = getComputedStyle(document.documentElement);
  const keepColor = styles.getPropertyValue('--keep').trim();
  const refiColor = styles.getPropertyValue('--refi').trim();
  const muted = styles.getPropertyValue('--muted').trim();
  const border = styles.getPropertyValue('--border').trim();
  const fg = styles.getPropertyValue('--fg').trim();
  const bg = styles.getPropertyValue('--bg').trim();

  const pad = { left: 92, right: 24, top: 34, bottom: 44 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const maxPeriod = Math.max(keepMonthly.length, refiMonthly.length);
  const keepTotal = keepMonthly.length ? keepMonthly[keepMonthly.length - 1].amount : 0;
  const refiTotal = refiMonthly.length ? refiMonthly[refiMonthly.length - 1].amount : 0;
  const maxValue = Math.max(keepTotal, refiTotal) * 1.04;
  if (maxPeriod === 0 || maxValue === 0) return;

  const x = (period) => pad.left + (period / maxPeriod) * plotW;
  const y = (value) => pad.top + plotH - (value / maxValue) * plotH;
  const months = (period) => Math.round(period * monthsPerPeriod);
  const cumulativeAt = (monthly, period) =>
    period <= 0 ? 0 : monthly[Math.min(period, monthly.length) - 1].amount;

  ctx.font = '12px system-ui, sans-serif';

  // Horizontal gridlines and dollar axis.
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const value = (maxValue / 4) * i;
    ctx.strokeStyle = border;
    ctx.beginPath();
    ctx.moveTo(pad.left, y(value));
    ctx.lineTo(width - pad.right, y(value));
    ctx.stroke();
    ctx.fillStyle = muted;
    ctx.textAlign = 'right';
    ctx.fillText(money.format(value), pad.left - 8, y(value) + 4);
  }
  ctx.save();
  ctx.translate(16, pad.top + plotH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.fillStyle = muted;
  ctx.fillText('cumulative paid', 0, 0);
  ctx.restore();

  // Month axis: ticks at a round month step.
  const maxMonths = months(maxPeriod);
  const stepMonths = [12, 24, 60, 120, 240].find((s) => maxMonths / s <= 8) ?? 240;
  ctx.fillStyle = muted;
  ctx.textAlign = 'center';
  for (let m = 0; m <= maxMonths; m += stepMonths) {
    const period = m / monthsPerPeriod;
    ctx.fillText(String(m), x(period), height - pad.bottom + 18);
  }
  ctx.fillText('months paid', pad.left + plotW / 2, height - 6);

  // Legend.
  const legend = [
    { color: keepColor, label: 'Keep current loan' },
    { color: refiColor, label: 'Refinance' },
  ];
  legend.forEach(({ color, label }, s) => {
    ctx.fillStyle = color;
    ctx.fillRect(pad.left + s * 190, 10, 18, 3);
    ctx.textAlign = 'left';
    ctx.fillText(label, pad.left + s * 190 + 24, 16);
  });

  // Shade the gap between the two cumulative lines.
  ctx.save();
  ctx.globalAlpha = 0.1;
  ctx.fillStyle = fg;
  ctx.beginPath();
  ctx.moveTo(x(0), y(0));
  refiMonthly.forEach((point, i) => ctx.lineTo(x(i + 1), y(point.amount)));
  for (let period = maxPeriod; period >= 0; period--) {
    ctx.lineTo(x(period), y(cumulativeAt(keepMonthly, period)));
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Cumulative payment lines (per period, unsampled).
  const series = [
    { monthly: keepMonthly, color: keepColor },
    { monthly: refiMonthly, color: refiColor },
  ];
  for (const { monthly, color } of series) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(x(0), y(0));
    monthly.forEach((point, i) => ctx.lineTo(x(i + 1), y(point.amount)));
    ctx.stroke();
  }

  const dot = (period, value, color) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x(period), y(value), 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = bg;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  };
  const label = (lines, px, py, align = 'left', color = fg) => {
    ctx.fillStyle = color;
    ctx.textAlign = align;
    lines.forEach((line, i) => ctx.fillText(line, px, py + i * 15));
  };

  // Refinance point: how much has already been paid by then. Both lines
  // share the same path up to here; the refinance line includes the
  // amount paid on the current loan before switching.
  if (refiStart > 0 && refiStart <= maxPeriod) {
    const paidByRefi = cumulativeAt(refiMonthly, refiStart);
    ctx.strokeStyle = muted;
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(x(refiStart), pad.top);
    ctx.lineTo(x(refiStart), pad.top + plotH);
    ctx.stroke();
    ctx.setLineDash([]);
    dot(refiStart, paidByRefi, refiColor);
    const labelX = Math.min(x(refiStart) + 10, width - pad.right - 190);
    label(
      [
        `Refinance at month ${months(refiStart)}`,
        `${money.format(paidByRefi)} already paid`,
      ],
      labelX,
      Math.max(y(paidByRefi) - 26, pad.top + 12)
    );
  }

  // Break-even marker.
  if (breakEven !== null && breakEven <= maxPeriod) {
    dot(breakEven, cumulativeAt(refiMonthly, breakEven), refiColor);
    label(
      [`Break-even month ${months(breakEven)}`],
      Math.min(x(breakEven) + 10, width - pad.right - 150),
      Math.min(y(cumulativeAt(refiMonthly, breakEven)) + 26, pad.top + plotH - 8)
    );
  }

  // Payoff markers: months paid out and final cumulative total.
  if (keepMonthly.length) {
    dot(keepMonthly.length, keepTotal, keepColor);
    label(
      [`Keep: paid off month ${months(keepMonthly.length)}`, money.format(keepTotal)],
      x(keepMonthly.length) - 10,
      Math.max(y(keepTotal) - 30, pad.top + 12),
      'right',
      keepColor
    );
  }
  if (refiMonthly.length) {
    dot(refiMonthly.length, refiTotal, refiColor);
    label(
      [`Refinance: paid off month ${months(refiMonthly.length)}`, money.format(refiTotal)],
      x(refiMonthly.length) - 10,
      Math.min(y(refiTotal) + 22, pad.top + plotH - 18),
      'right',
      refiColor
    );
  }

  // Hover crosshair with values at that month.
  if (hoverPeriod !== null && hoverPeriod >= 0 && hoverPeriod <= maxPeriod) {
    const keepAt = cumulativeAt(keepMonthly, hoverPeriod);
    const refiAt = cumulativeAt(refiMonthly, hoverPeriod);
    ctx.strokeStyle = muted;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x(hoverPeriod), pad.top);
    ctx.lineTo(x(hoverPeriod), pad.top + plotH);
    ctx.stroke();
    if (hoverPeriod <= keepMonthly.length) dot(hoverPeriod, keepAt, keepColor);
    if (hoverPeriod <= refiMonthly.length) dot(hoverPeriod, refiAt, refiColor);

    const lines = [
      `Month ${months(hoverPeriod)}`,
      `Keep: ${moneyExact.format(keepAt)}`,
      `Refinance: ${moneyExact.format(refiAt)}`,
      `Difference: ${moneyExact.format(refiAt - keepAt)}`,
    ];
    ctx.font = '12px system-ui, sans-serif';
    const boxW = Math.max(...lines.map((line) => ctx.measureText(line).width)) + 20;
    const boxH = lines.length * 16 + 14;
    let boxX = x(hoverPeriod) + 14;
    if (boxX + boxW > width - pad.right) boxX = x(hoverPeriod) - boxW - 14;
    const boxY = pad.top + 8;
    ctx.fillStyle = bg;
    ctx.strokeStyle = border;
    ctx.beginPath();
    ctx.roundRect(boxX, boxY, boxW, boxH, 6);
    ctx.fill();
    ctx.stroke();
    label(lines, boxX + 10, boxY + 20);
  }
}

function onChartHover(event) {
  if (!chartState) return;
  const target = event.currentTarget;
  const rect = target.getBoundingClientRect();
  const scaleX = target.width / rect.width;
  const px = (event.clientX - rect.left) * scaleX;
  const padLeft = 92;
  const plotW = target.width - padLeft - 24;
  const maxPeriod = Math.max(chartState.keepMonthly.length, chartState.refiMonthly.length);
  const period = Math.round(((px - padLeft) / plotW) * maxPeriod);
  drawCharts({ ...chartState, hoverPeriod: Math.max(0, Math.min(maxPeriod, period)) });
}
function onChartLeave() {
  if (chartState) drawCharts({ ...chartState, hoverPeriod: null });
}
canvas.addEventListener('mousemove', onChartHover);
canvas.addEventListener('mouseleave', onChartLeave);
diffCanvas.addEventListener('mousemove', onChartHover);
diffCanvas.addEventListener('mouseleave', onChartLeave);


/**
 * Difference panel: refinance cumulative minus keep cumulative, by month.
 * Below zero, refinancing is ahead; above zero, keeping is ahead.
 * Shares the main chart's x scale and hover position.
 */
function drawDiffChart(state) {
  const { keepMonthly, refiMonthly, monthsPerPeriod, hoverPeriod } = state;
  const ctx = diffCanvas.getContext('2d');
  const { width, height } = diffCanvas;
  ctx.clearRect(0, 0, width, height);

  const styles = getComputedStyle(document.documentElement);
  const keepColor = styles.getPropertyValue('--keep').trim();
  const refiColor = styles.getPropertyValue('--refi').trim();
  const muted = styles.getPropertyValue('--muted').trim();
  const border = styles.getPropertyValue('--border').trim();
  const fg = styles.getPropertyValue('--fg').trim();
  const bg = styles.getPropertyValue('--bg').trim();

  const pad = { left: 92, right: 24, top: 26, bottom: 40 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const maxPeriod = Math.max(keepMonthly.length, refiMonthly.length);
  if (maxPeriod === 0) return;

  const cumulativeAt = (monthly, period) =>
    period <= 0 ? 0 : monthly[Math.min(period, monthly.length) - 1].amount;
  const diffAt = (period) => cumulativeAt(refiMonthly, period) - cumulativeAt(keepMonthly, period);

  let minDiff = 0;
  let maxDiff = 0;
  let minPeriod = 0;
  for (let period = 0; period <= maxPeriod; period++) {
    const d = diffAt(period);
    if (d < minDiff) { minDiff = d; minPeriod = period; }
    if (d > maxDiff) maxDiff = d;
  }
  const span = Math.max(maxDiff - minDiff, 1) * 1.15;
  const yTop = maxDiff + span * 0.08;
  const yBottom = yTop - span;

  const x = (period) => pad.left + (period / maxPeriod) * plotW;
  const y = (value) => pad.top + ((yTop - value) / span) * plotH;
  const months = (period) => Math.round(period * monthsPerPeriod);

  ctx.font = '12px system-ui, sans-serif';
  ctx.fillStyle = fg;
  ctx.textAlign = 'left';
  ctx.fillText('Difference: refinance \u2212 keep (cumulative)', pad.left, 16);

  // Fill below zero (refinance ahead) and above zero (keep ahead).
  const fillSide = (color, clipTop, clipBottom) => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.left, clipTop, plotW, clipBottom - clipTop);
    ctx.clip();
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x(0), y(0));
    for (let period = 1; period <= maxPeriod; period++) ctx.lineTo(x(period), y(diffAt(period)));
    ctx.lineTo(x(maxPeriod), y(0));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };
  fillSide(refiColor, y(0), pad.top + plotH);
  fillSide(keepColor, pad.top, y(0));

  // Zero line and dollar ticks.
  ctx.strokeStyle = fg;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(pad.left, y(0));
  ctx.lineTo(width - pad.right, y(0));
  ctx.stroke();
  ctx.lineWidth = 1;
  ctx.fillStyle = muted;
  ctx.textAlign = 'right';
  for (const value of [maxDiff, 0, minDiff]) {
    ctx.fillText(money.format(value), pad.left - 8, y(value) + 4);
  }
  ctx.textAlign = 'left';
  ctx.fillStyle = keepColor;
  ctx.fillText('keep ahead', pad.left + 8, Math.max(y(0) - 8, pad.top + 12));
  ctx.fillStyle = refiColor;
  ctx.fillText('refinance ahead', pad.left + 8, Math.min(y(0) + 18, pad.top + plotH - 6));

  // Difference line.
  ctx.strokeStyle = fg;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x(0), y(0));
  for (let period = 1; period <= maxPeriod; period++) ctx.lineTo(x(period), y(diffAt(period)));
  ctx.stroke();

  // Month axis, aligned with the main chart.
  const maxMonths = months(maxPeriod);
  const stepMonths = [12, 24, 60, 120, 240].find((s) => maxMonths / s <= 8) ?? 240;
  ctx.fillStyle = muted;
  ctx.textAlign = 'center';
  for (let m = 0; m <= maxMonths; m += stepMonths) {
    ctx.fillText(String(m), x(m / monthsPerPeriod), height - pad.bottom + 18);
  }
  ctx.fillText('months paid', pad.left + plotW / 2, height - 6);

  const dot = (period, value, color) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x(period), y(value), 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = bg;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  };

  // Maximum savings point and final difference.
  if (minDiff < 0) {
    dot(minPeriod, minDiff, refiColor);
    ctx.fillStyle = refiColor;
    ctx.textAlign = 'center';
    ctx.fillText(
      `max savings ${money.format(-minDiff)} at month ${months(minPeriod)}`,
      Math.min(Math.max(x(minPeriod), pad.left + 110), width - pad.right - 110),
      Math.min(y(minDiff) + 20, pad.top + plotH - 6)
    );
  }
  const finalDiff = diffAt(maxPeriod);
  dot(maxPeriod, finalDiff, finalDiff < 0 ? refiColor : keepColor);
  ctx.fillStyle = fg;
  ctx.textAlign = 'right';
  ctx.fillText(
    `final ${money.format(finalDiff)}`,
    x(maxPeriod) - 10,
    finalDiff >= 0 ? Math.max(y(finalDiff) - 10, pad.top + 12) : Math.min(y(finalDiff) + 20, pad.top + plotH - 6)
  );

  // Hover crosshair, synced with the main chart.
  if (hoverPeriod !== null && hoverPeriod >= 0 && hoverPeriod <= maxPeriod) {
    ctx.strokeStyle = muted;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x(hoverPeriod), pad.top);
    ctx.lineTo(x(hoverPeriod), pad.top + plotH);
    ctx.stroke();
    dot(hoverPeriod, diffAt(hoverPeriod), fg);
    ctx.fillStyle = fg;
    ctx.textAlign = hoverPeriod > maxPeriod / 2 ? 'right' : 'left';
    const labelX = hoverPeriod > maxPeriod / 2 ? x(hoverPeriod) - 10 : x(hoverPeriod) + 10;
    ctx.fillText(
      `Month ${months(hoverPeriod)}: ${moneyExact.format(diffAt(hoverPeriod))}`,
      labelX,
      pad.top + 14
    );
  }
}

function drawCharts(state) {
  drawChart(state);
  drawDiffChart(state);
}

function render() {
  const currentLoan = readLoan('current');
  const refinanceLoan = readLoan('refinance');
  const takeNth = Number(form.elements.takeNth.value);

  const result = refinanceProjection({ takeNth, currentLoan, refinanceLoan });
  if (!result.ok) {
    errorEl.hidden = false;
    errorEl.textContent =
      'Invalid values. Amounts, rates, and terms must be positive, ' +
      'payments per year must be more than 1, start must not exceed end, ' +
      'and "show every Nth period" must be at least 1.';
    summaryEl.innerHTML = '';
    tableBody.innerHTML = '';
    chartState = null;
    canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    diffCanvas.getContext('2d').clearRect(0, 0, diffCanvas.width, diffCanvas.height);
    return;
  }
  errorEl.hidden = true;

  // Per-period series; display sampling adds the final period when the
  // horizon is not a multiple of takeNth (e.g. 430 periods at takeNth 12).
  const keepMonthly = accumulationOnIndividualLoan(currentLoan, 1);
  const refiMonthly = combinedAccumulation([currentLoan, refinanceLoan], 1);
  const keep = sampledPoints(keepMonthly, takeNth);
  const refi = sampledPoints(refiMonthly, takeNth);
  const keepTotal = keepMonthly.length ? keepMonthly[keepMonthly.length - 1].amount : 0;
  const refiTotal = refiMonthly.length ? refiMonthly[refiMonthly.length - 1].amount : 0;
  const breakEven = breakEvenPeriod(currentLoan, refinanceLoan);

  summaryEl.innerHTML = `
    <div class="card">
      <h2>Current loan payment</h2>
      <div class="value">${moneyExact.format(monthlyPayment(currentLoan))}</div>
      <div class="note">per period, ${currentLoan.label}</div>
    </div>
    <div class="card">
      <h2>Refinance payment</h2>
      <div class="value">${moneyExact.format(monthlyPayment(refinanceLoan))}</div>
      <div class="note">per period, ${refinanceLoan.label}</div>
    </div>
    <div class="card">
      <h2>Total if you keep</h2>
      <div class="value">${money.format(keepTotal)}</div>
      <div class="note">full term of the current loan</div>
    </div>
    <div class="card">
      <h2>Total if you refinance</h2>
      <div class="value">${money.format(refiTotal)}</div>
      <div class="note">both segments combined</div>
    </div>
    <div class="card">
      <h2>Break-even</h2>
      <div class="value">${breakEven === null ? 'Never' : 'Period ' + breakEven}</div>
      <div class="note">${breakEven === null
        ? 'refinancing stays more expensive throughout'
        : 'refinancing pulls ahead from here'}</div>
    </div>`;

  drawCharts({
    keepMonthly,
    refiMonthly,
    refiStart: refinanceLoan.start,
    breakEven,
    monthsPerPeriod: 12 / currentLoan.loanDetails.paymentFrequency,
    hoverPeriod: null,
  });

  const periods = [...new Set([...keep, ...refi].map((point) => point.period))].sort(
    (a, b) => a - b
  );
  const rows = [];
  for (const period of periods) {
    const keepAt =
      period <= keepMonthly.length ? keepMonthly[period - 1].amount : keepTotal;
    const refiAt = period <= refiMonthly.length ? refiMonthly[period - 1].amount : null;
    const diff = refiAt === null ? null : refiAt - keepAt;
    rows.push(`<tr>
      <td>${period}</td>
      <td>${moneyExact.format(keepAt)}</td>
      <td>${refiAt === null ? '—' : moneyExact.format(refiAt)}</td>
      <td class="${diff !== null && diff < 0 ? 'negative' : ''}">${
        diff === null ? '—' : moneyExact.format(diff)
      }</td>
    </tr>`);
  }
  tableBody.innerHTML = rows.join('');
}

form.addEventListener('input', render);
render();
