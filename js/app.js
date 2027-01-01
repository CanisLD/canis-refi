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

function drawChart(keep, refi) {
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);

  const styles = getComputedStyle(document.documentElement);
  const keepColor = styles.getPropertyValue('--keep').trim();
  const refiColor = styles.getPropertyValue('--refi').trim();
  const muted = styles.getPropertyValue('--muted').trim();
  const border = styles.getPropertyValue('--border').trim();

  const pad = { left: 90, right: 16, top: 28, bottom: 36 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const maxPeriod = Math.max(
    keep.length ? keep[keep.length - 1].period : 0,
    refi.length ? refi[refi.length - 1].period : 0
  );
  const maxValue = Math.max(
    keep.length ? keep[keep.length - 1].amount : 0,
    refi.length ? refi[refi.length - 1].amount : 0
  );
  if (maxPeriod === 0 || maxValue === 0) return;

  const x = (period) => pad.left + (period / maxPeriod) * plotW;
  const y = (value) => pad.top + plotH - (value / maxValue) * plotH;

  ctx.font = '12px system-ui, sans-serif';
  ctx.strokeStyle = border;
  ctx.fillStyle = muted;
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const value = (maxValue / 4) * i;
    ctx.beginPath();
    ctx.moveTo(pad.left, y(value));
    ctx.lineTo(width - pad.right, y(value));
    ctx.stroke();
    ctx.textAlign = 'right';
    ctx.fillText(money.format(value), pad.left - 8, y(value) + 4);
  }
  ctx.textAlign = 'center';
  for (let i = 0; i <= 4; i++) {
    const period = Math.round((maxPeriod / 4) * i);
    ctx.fillText(String(period), x(period), height - pad.bottom + 18);
  }
  ctx.fillText('period', pad.left + plotW / 2, height - 4);

  const series = [
    { data: keep, color: keepColor, label: 'Keep current loan' },
    { data: refi, color: refiColor, label: 'Refinance' },
  ];
  series.forEach(({ data, color }, s) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x(0), y(0));
    data.forEach((point) => ctx.lineTo(x(point.period), y(point.amount)));
    ctx.stroke();

    ctx.fillStyle = color;
    ctx.fillRect(pad.left + s * 190, 6, 18, 3);
    ctx.textAlign = 'left';
    ctx.fillText(series[s].label, pad.left + s * 190 + 24, 12);
  });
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
    canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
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

  drawChart(keep, refi);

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
