// Port of the Java tests (LoanAmortizationTest, FinanceProjectionTest)
// using the MockedLoans fixtures. Run: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  amortizationSchedule,
  projectedPayments,
  combinedAccumulation,
  accumulationOnIndividualLoan,
  refinanceProjection,
  roundHalfEven,
} from '../js/core.js';

const loanA = {
  label: 'Loan A',
  start: 0,
  end: 69,
  cost: 4000.0,
  loanDetails: { amount: 500000.0, interestRate: 0.035, paymentFrequency: 12, numberOfTerms: 30 },
};
const loanB = {
  label: 'Loan B',
  start: 69,
  end: 430,
  cost: 5000.0,
  loanDetails: { amount: 440000.0, interestRate: 0.03, paymentFrequency: 12, numberOfTerms: 30 },
};

const expectedHead = [
  { amount: 2245.22, principal: 786.89, interest: 1458.33, balance: 499213.11 },
  { amount: 2245.22, principal: 789.19, interest: 1456.04, balance: 498423.92 },
  { amount: 2245.22, principal: 791.49, interest: 1453.74, balance: 497632.44 },
  { amount: 2245.22, principal: 793.8, interest: 1451.43, balance: 496838.64 },
  { amount: 2245.22, principal: 796.11, interest: 1449.11, balance: 496042.53 },
];

const expectedTransition = [
  { amount: 2245.22, principal: 956.44, interest: 1288.78, balance: 440911.25 },
  { amount: 2245.22, principal: 959.23, interest: 1285.99, balance: 439952.02 },
  { amount: 1855.06, principal: 755.06, interest: 1100.0, balance: 439244.94 },
  { amount: 1855.06, principal: 756.95, interest: 1098.11, balance: 438488.0 },
];

function assertPaymentEquals(actual, expected) {
  for (const key of ['amount', 'principal', 'interest', 'balance']) {
    assert.equal(roundHalfEven(actual[key]), expected[key], `${key}: ${actual[key]} != ${expected[key]}`);
  }
}

test('loan amortization matches Java expectations', () => {
  const payments = amortizationSchedule(loanA.loanDetails);
  assert.equal(payments.length, 360);
  assert.equal(roundHalfEven(payments[payments.length - 1].balance), 0);
  expectedHead.forEach((expected, i) => assertPaymentEquals(payments[i], expected));
});

test('finance projection transition matches Java expectations', () => {
  const payments = projectedPayments([loanA, loanB]);
  for (let i = 67; i < 71; i++) {
    assertPaymentEquals(payments[i], expectedTransition[i - 67]);
  }
});

test('accumulated totals match Java expectations', () => {
  const combined = combinedAccumulation([loanA, loanB]);
  const expectedTotal = roundHalfEven(2245.22 * 69 + 1855.06 * 360 + 4000.0 + 5000.0);
  assert.equal(combined[combined.length - 1].amount, expectedTotal);

  const onLoanA = accumulationOnIndividualLoan(loanA);
  const expectedTotalA = roundHalfEven(2245.22 * 360 + 4000.0);
  assert.equal(onLoanA[onLoanA.length - 1].amount, expectedTotalA);
});

test('takeNth samples every nth entry', () => {
  const yearly = combinedAccumulation([loanA, loanB], 12);
  const monthly = combinedAccumulation([loanA, loanB], 1);
  assert.equal(yearly.length, Math.floor(monthly.length / 12));
  assert.deepEqual(yearly[0], monthly[11]);
});

test('refinanceProjection validates like the Java handler', () => {
  assert.equal(refinanceProjection({ takeNth: 12, currentLoan: loanA, refinanceLoan: loanB }).ok, true);
  assert.equal(refinanceProjection({ takeNth: 0, currentLoan: loanA, refinanceLoan: loanB }).ok, false);
  const badRate = structuredClone(loanA);
  badRate.loanDetails.interestRate = 0;
  assert.equal(refinanceProjection({ takeNth: 1, currentLoan: badRate, refinanceLoan: loanB }).ok, false);
});

test('chosen payment per period recalculates the schedule', () => {
  const higher = amortizationSchedule(loanA.loanDetails, 3000);
  assert.ok(higher.length < 360, 'larger payment pays off early');
  assert.equal(roundHalfEven(higher[higher.length - 1].balance), 0);
  assert.ok(higher[higher.length - 1].amount <= 3000, 'final payment is smaller');
  const higherTotal = higher.reduce((sum, p) => sum + p.amount, 0);
  assert.ok(higherTotal < 2245.22 * 360, 'less interest overall');

  const lower = amortizationSchedule(loanA.loanDetails, 2000);
  assert.ok(lower.length > 360, 'smaller payment extends past the term');
  assert.equal(roundHalfEven(lower[lower.length - 1].balance), 0);

  // Default (no chosen payment) is unchanged.
  assert.equal(amortizationSchedule(loanA.loanDetails).length, 360);
});

test('chosen payment flows into projections and validation', () => {
  const loan = { ...loanA, cost: 0, paymentPerPeriod: 3000 };
  const accumulation = accumulationOnIndividualLoan(loan, 1);
  assert.ok(accumulation.length < 360);
  assert.equal(refinanceProjection({ takeNth: 12, currentLoan: loan, refinanceLoan: loanB }).ok, true);
  assert.equal(
    refinanceProjection({ takeNth: 12, currentLoan: { ...loan, paymentPerPeriod: 0 }, refinanceLoan: loanB }).ok,
    false
  );
});

test('cumulativeByMonth aligns different payment frequencies on time', async () => {
  const { cumulativeByMonth } = await import('../js/core.js');
  const quarterlyRefi = {
    ...loanB,
    cost: 0,
    loanDetails: { ...loanB.loanDetails, paymentFrequency: 4 },
  };
  const current = { ...loanA, cost: 0 };
  const { keep, refinance } = cumulativeByMonth(current, quarterlyRefi, 70);
  assert.equal(keep.length, 360);
  assert.equal(refinance.length, 430); // 70 months + 120 quarterly payments over 360 months
  // Before the refinance point both scenarios have paid the same.
  assert.equal(refinance[69].amount, keep[69].amount);
  // Quarterly payments land every 3 months: no change in between.
  assert.equal(refinance[71].amount, refinance[70].amount);
  assert.ok(refinance[72].amount > refinance[71].amount);
  // Totals are complete at the final month.
  assert.ok(refinance[429].amount > refinance[69].amount);
});

test('cumulativeByMonth matches per-period accumulation at equal frequency', async () => {
  const { cumulativeByMonth } = await import('../js/core.js');
  const { keep, refinance } = cumulativeByMonth(loanA, loanB, 69);
  const keepExpected = accumulationOnIndividualLoan(loanA, 1);
  const refiExpected = combinedAccumulation([loanA, loanB], 1);
  assert.equal(keep.length, keepExpected.length);
  assert.equal(keep[keep.length - 1].amount, keepExpected[keepExpected.length - 1].amount);
  assert.equal(refinance.length, refiExpected.length);
  assert.equal(
    refinance[refinance.length - 1].amount,
    refiExpected[refiExpected.length - 1].amount
  );
});
