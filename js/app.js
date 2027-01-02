import {
  refinanceProjection,
  cumulativeByMonth,
  amortizationSchedule,
} from './core.js';

const form = document.getElementById('inputs');
const errorEl = document.getElementById('error');
const summaryEl = document.getElementById('summary');
const tableBody = document.querySelector('#results tbody');
const originalAmortBody = document.querySelector('#originalAmort tbody');
const originalAmortFoot = document.querySelector('#originalAmort tfoot');
const refinancedAmortBody = document.querySelector('#refinancedAmort tbody');
const refinancedAmortFoot = document.querySelector('#refinancedAmort tfoot');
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
  const paymentValue = get('Payment').trim();
  const loanDetails = {
    amount: num('Amount'),
    interestRate: num('Rate') / 100,
    paymentFrequency: num('Frequency'),
    numberOfTerms: num('Terms'),
  };
  const paymentPerPeriod = paymentValue === '' ? undefined : Number(paymentValue);
  // Start/end periods are derived, not entered: the current loan runs
  // from 0 to the refinance point, and the refinance loan runs from
  // there until its schedule pays off.
  const refinanceAfter = Number(form.elements.refinanceAfter.value);
  let start;
  let end;
  if (prefix === 'current') {
    start = 0;
    end = refinanceAfter;
  } else {
    start = refinanceAfter;
    const { amount, interestRate, paymentFrequency, numberOfTerms } = loanDetails;
    const valid = amount > 0 && interestRate > 0 && paymentFrequency > 1 && numberOfTerms >= 1
      && (paymentPerPeriod === undefined || paymentPerPeriod > 0);
    end = start + (valid ? amortizationSchedule(loanDetails, paymentPerPeriod).length : 0);
  }
  return {
    label: get('Label'),
    start,
    end,
    cost: num('Cost'),
    paymentPerPeriod,
    loanDetails,
  };
}

function calculatedPayment(loan) {
  const schedule = amortizationSchedule(loan.loanDetails);
  return schedule.length ? schedule[0].amount : 0;
}

function monthlyPayment(loan) {
  return loan.paymentPerPeriod ?? calculatedPayment(loan);
}

/**
 * Payment fields default to the calculated amortized payment, shown as
 * the suggested input (placeholder). Until the user edits a payment
 * field themselves, its value tracks the calculated payment as amount/
 * rate/term/frequency change. Once edited, their value stands — and an
 * emptied field stays empty and invalid, so it can be retyped, rather
 * than refilling with the default.
 */
/**
 * The refinance amount defaults to the current loan's remaining balance
 * at the refinance point. Same pattern as the payment fields: the
 * calculated value is the suggested input (placeholder), the field
 * tracks it until edited, and an emptied field stays empty and invalid.
 */
function syncRefinanceAmountDefault() {
  const field = form.elements.refinanceAmount;
  const current = readLoan('current');
  const { amount, interestRate, paymentFrequency, numberOfTerms } = current.loanDetails;
  const refinanceAfter = Number(form.elements.refinanceAfter.value);
  if (!(amount > 0 && interestRate > 0 && paymentFrequency > 1 && numberOfTerms >= 1)) return;
  if (!(refinanceAfter >= 0)) return;
  if (current.paymentPerPeriod !== undefined && !(current.paymentPerPeriod > 0)) return;
  const schedule = amortizationSchedule(current.loanDetails, current.paymentPerPeriod);
  const balance = refinanceAfter === 0
    ? amount
    : schedule[Math.min(refinanceAfter, schedule.length) - 1].balance;
  const suggested = balance.toFixed(2);
  field.placeholder = suggested;
  if (field.dataset.custom !== 'true') field.value = suggested;
}

function syncPaymentDefaults() {
  syncRefinanceAmountDefault();
  for (const prefix of ['current', 'refinance']) {
    const field = form.elements[prefix + 'Payment'];
    const loan = readLoan(prefix);
    const { amount, interestRate, paymentFrequency, numberOfTerms } = loan.loanDetails;
    if (!(amount > 0 && interestRate > 0 && paymentFrequency > 1 && numberOfTerms >= 1)) continue;
    const suggested = calculatedPayment(loan).toFixed(2);
    field.placeholder = suggested;
    if (field.dataset.custom !== 'true') field.value = suggested;
  }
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
  const { keepMonthly, refiMonthly, refiStart, monthsPerPeriod, hoverPeriod } = state;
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
    period < 1 ? 0 : monthly[Math.min(Math.floor(period), monthly.length) - 1].amount;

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

  // Dotted guide lines from the y axis to each final cumulative payment,
  // with the exact totals labeled on the axis.
  const finals = [
    { monthly: keepMonthly, total: keepTotal, color: keepColor },
    { monthly: refiMonthly, total: refiTotal, color: refiColor },
  ].filter(({ monthly }) => monthly.length > 0);
  ctx.save();
  ctx.setLineDash([3, 4]);
  ctx.lineWidth = 1.5;
  for (const { monthly, total, color } of finals) {
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(pad.left, y(total));
    ctx.lineTo(x(monthly.length), y(total));
    ctx.stroke();
  }
  ctx.restore();
  const labelYs = finals.map(({ total }) => y(total) + 4);
  if (labelYs.length === 2 && Math.abs(labelYs[0] - labelYs[1]) < 15) {
    const mid = (labelYs[0] + labelYs[1]) / 2;
    const order = labelYs[0] < labelYs[1] ? [0, 1] : [1, 0];
    labelYs[order[0]] = mid - 8;
    labelYs[order[1]] = mid + 8;
  }
  ctx.font = 'bold 12px system-ui, sans-serif';
  ctx.textAlign = 'right';
  finals.forEach(({ total, color }, i) => {
    ctx.fillStyle = color;
    ctx.fillText(money.format(total), pad.left - 8, labelYs[i]);
  });
  ctx.font = '12px system-ui, sans-serif';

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

  const notes = [];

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
    dot(refiStart, paidByRefi, '#ffffff');
    notes.push({
      color: '#ffffff',
      text: `Refinance at month ${months(refiStart)} \u2014 ${money.format(paidByRefi)} already paid`,
    });
  }

  // Payoff markers: months paid out and final cumulative total.
  if (keepMonthly.length) {
    dot(keepMonthly.length, keepTotal, keepColor);
    notes.push({
      color: keepColor,
      text: `Keep: paid off month ${months(keepMonthly.length)} \u00b7 ${money.format(keepTotal)}`,
    });
  }
  if (refiMonthly.length) {
    dot(refiMonthly.length, refiTotal, refiColor);
    notes.push({
      color: refiColor,
      text: `Refinance: paid off month ${months(refiMonthly.length)} \u00b7 ${money.format(refiTotal)}`,
    });
  }

  // Annotation notes in the lower right, clear of the lines.
  ctx.textAlign = 'right';
  notes.forEach(({ color, text }, i) => {
    const noteY = pad.top + plotH - 12 - (notes.length - 1 - i) * 18;
    ctx.save();
    if (color === '#ffffff') {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
      ctx.shadowBlur = 3;
      ctx.shadowOffsetY = 1;
    }
    ctx.fillStyle = color;
    ctx.fillText(text, width - pad.right - 12, noteY);
    ctx.restore();
  });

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
    period < 1 ? 0 : monthly[Math.min(Math.floor(period), monthly.length) - 1].amount;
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

  // Final difference.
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


/**
 * Full amortization schedule for one loan over its own term:
 * per period payment split into interest and principal, with the
 * remaining balance. Periods count from the start of that loan.
 */
function amortizationTable(loan) {
  const schedule = amortizationSchedule(loan.loanDetails, loan.paymentPerPeriod);
  let totalPaid = 0;
  let totalInterest = 0;
  let totalPrincipal = 0;
  const rows = schedule.map((payment, i) => {
    totalPaid += payment.amount;
    totalInterest += payment.interest;
    totalPrincipal += payment.principal;
    return `<tr>
      <td>${i + 1}</td>
      <td>${moneyExact.format(payment.amount)}</td>
      <td>${moneyExact.format(payment.interest)}</td>
      <td>${moneyExact.format(payment.principal)}</td>
      <td>${moneyExact.format(payment.balance)}</td>
    </tr>`;
  });
  const foot = `<tr>
    <td>Total</td>
    <td>${moneyExact.format(totalPaid)}</td>
    <td>${moneyExact.format(totalInterest)}</td>
    <td>${moneyExact.format(totalPrincipal)}</td>
    <td></td>
  </tr>`;
  return { rows: rows.join(''), foot };
}

// Tab switching for the table panels.
for (const button of document.querySelectorAll('.tabs button')) {
  button.addEventListener('click', () => {
    for (const other of document.querySelectorAll('.tabs button')) {
      other.setAttribute('aria-selected', String(other === button));
    }
    for (const panel of document.querySelectorAll('.tab-panel')) {
      panel.hidden = panel.id !== `tab-${button.dataset.tab}`;
    }
  });
}

function render() {
  const suggestedFields = [
    { name: 'currentPayment', label: 'Current loan payment' },
    { name: 'refinancePayment', label: 'Refinance loan payment' },
    { name: 'refinanceAmount', label: 'Refinance amount' },
  ];
  const emptyFields = suggestedFields.filter(
    ({ name }) => form.elements[name].value.trim() === ''
  );
  for (const { name, label } of suggestedFields) {
    const field = form.elements[name];
    const invalid = emptyFields.some((empty) => empty.name === name);
    field.setAttribute('aria-invalid', String(invalid));
    field.setCustomValidity(
      invalid ? `Enter the ${label.toLowerCase()}. Suggested: ${field.placeholder}` : ''
    );
  }
  for (const button of document.querySelectorAll('.use-suggested')) {
    const field = form.elements[button.dataset.suggestedFor];
    button.hidden = field.value.trim() !== '';
    button.textContent = `Use suggested ${moneyExact.format(Number(field.placeholder))}`;
  }
  if (emptyFields.length > 0) {
    const suggestions = emptyFields
      .map(({ name, label }) => {
        const field = form.elements[name];
        return `${label} is empty — suggested ${moneyExact.format(Number(field.placeholder))}.`;
      })
      .join(' ');
    errorEl.hidden = false;
    errorEl.textContent = suggestions;
    return;
  }

  const currentLoan = readLoan('current');
  const refinanceLoan = readLoan('refinance');
  const takeNth = Number(form.elements.takeNth.value);

  const result = refinanceProjection({ takeNth, currentLoan, refinanceLoan });
  if (!result.ok) {
    errorEl.hidden = false;
    errorEl.textContent =
      'Invalid values. Amounts, rates, terms, and payments must be positive, ' +
      'payments per year must be more than 1, start must not exceed end, ' +
      'and "show every Nth period" must be at least 1.';
    summaryEl.innerHTML = '';
    tableBody.innerHTML = '';
    originalAmortBody.innerHTML = '';
    originalAmortFoot.innerHTML = '';
    refinancedAmortBody.innerHTML = '';
    refinancedAmortFoot.innerHTML = '';
    chartState = null;
    canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    diffCanvas.getContext('2d').clearRect(0, 0, diffCanvas.width, diffCanvas.height);
    return;
  }
  errorEl.hidden = true;

  // Cumulative-by-month series, aligned on time so different
  // payments-per-year frequencies compare correctly. Display sampling
  // adds the final month when the horizon is not a multiple of takeNth.
  const refinanceAfter = Number(form.elements.refinanceAfter.value);
  const { keep: keepMonthly, refinance: refiMonthly } = cumulativeByMonth(
    currentLoan,
    refinanceLoan,
    refinanceAfter
  );
  const keep = sampledPoints(keepMonthly, takeNth);
  const refi = sampledPoints(refiMonthly, takeNth);
  const keepTotal = keepMonthly.length ? keepMonthly[keepMonthly.length - 1].amount : 0;
  const refiTotal = refiMonthly.length ? refiMonthly[refiMonthly.length - 1].amount : 0;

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
</div>`;

  drawCharts({
    keepMonthly,
    refiMonthly,
    refiStart: refinanceAfter * (12 / currentLoan.loanDetails.paymentFrequency),
    monthsPerPeriod: 1,
    hoverPeriod: null,
  });

  const periods = [...new Set([...keep, ...refi].map((point) => point.period))].sort(
    (a, b) => a - b
  );
  const rows = [];
  for (const period of periods) {
    const keepAt =
      period <= keepMonthly.length ? keepMonthly[period - 1].amount : keepTotal;
    // Carry each scenario's final cumulative value past its payoff, so
    // the difference is shown until both terms have ended.
    const refiAt =
      period <= refiMonthly.length ? refiMonthly[period - 1].amount : refiTotal;
    const diff = refiAt - keepAt;
    rows.push(`<tr>
      <td>${period}</td>
      <td>${moneyExact.format(keepAt)}</td>
      <td>${moneyExact.format(refiAt)}</td>
      <td class="${diff < 0 ? 'negative' : ''}">${moneyExact.format(diff)}</td>
    </tr>`);
  }
  tableBody.innerHTML = rows.join('');

  const originalAmort = amortizationTable(currentLoan);
  originalAmortBody.innerHTML = originalAmort.rows;
  originalAmortFoot.innerHTML = originalAmort.foot;
  const refinancedAmort = amortizationTable(refinanceLoan);
  refinancedAmortBody.innerHTML = refinancedAmort.rows;
  refinancedAmortFoot.innerHTML = refinancedAmort.foot;
}

// Live updates, debounced: recalculate 250ms after the last keystroke
// so mid-typing states (3, 30, 300 on the way to 3000) never render.
let renderTimer = null;

/**
 * Accept the suggested (calculated) payment into an empty payment field.
 * Accepting the default means the field goes back to tracking the
 * calculated value as other inputs change.
 */
function acceptSuggested(fieldName) {
  const field = form.elements[fieldName];
  if (field.value.trim() !== '' || !field.placeholder) return;
  field.value = field.placeholder;
  delete field.dataset.custom;
  syncPaymentDefaults();
  clearTimeout(renderTimer);
  render();
  field.focus();
}

for (const button of document.querySelectorAll('.use-suggested')) {
  button.addEventListener('click', () => acceptSuggested(button.dataset.suggestedFor));
}

// Tab or Enter in an empty payment field accepts the suggestion,
// the autocomplete convention; Tab then moves on as usual.
for (const fieldName of ['currentPayment', 'refinancePayment', 'refinanceAmount']) {
  form.elements[fieldName].addEventListener('keydown', (event) => {
    if ((event.key === 'Tab' && !event.shiftKey) || event.key === 'Enter') {
      if (event.currentTarget.value.trim() === '') {
        acceptSuggested(fieldName);
        if (event.key === 'Enter') event.preventDefault();
      }
    }
  });
}

function scheduleRender() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(render, 250);
}

form.addEventListener('input', (event) => {
  if (['currentPayment', 'refinancePayment', 'refinanceAmount'].includes(event.target.name)) {
    event.target.dataset.custom = 'true';
  }
  syncPaymentDefaults();
  scheduleRender();
});
syncPaymentDefaults();
render();
