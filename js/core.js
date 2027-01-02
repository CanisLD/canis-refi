// canis-refi core logic — client-side port of the Java implementation
// (LoanAmortization.java, FinanceProjection.java, RefinanceProjectionHandler.java
// from PR #1, branch feature-loan-amortization).
//
// Semantics are preserved faithfully, including validation rules and the
// way upfront loan costs are applied. Money accumulation rounds each
// payment to cents with HALF_EVEN (banker's) rounding before summing,
// matching the Java BigDecimal behavior.

export const MINIMUM_TAKE_NTH = 1;
export const DEFAULT_TAKE_NTH = 1;

/** Round to cents, half-even, returning integer cents. */
export function roundHalfEvenCents(value) {
  // Clean up binary floating-point noise before deciding the tie.
  const scaled = Math.round(value * 100 * 1e6) / 1e6;
  const floor = Math.floor(scaled);
  const diff = scaled - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  // Exact tie: round to even.
  return floor % 2 === 0 ? floor : floor + 1;
}

/** Round to cents, half-even, returning dollars. */
export function roundHalfEven(value) {
  return roundHalfEvenCents(value) / 100;
}

// ---------------------------------------------------------------------------
// LoanAmortization
// ---------------------------------------------------------------------------

// Payment = (P x (r / n) x (1 + r / n)^(n*t)) / ((1 + r / n)^(n*t) - 1)
export function calcAmortizedPayment(loanAmount, perPaymentInterestRate, totalNumberOfPayments) {
  const loanTermInterestRate = Math.pow(1 + perPaymentInterestRate, totalNumberOfPayments);
  return loanAmount * ((perPaymentInterestRate * loanTermInterestRate) / (loanTermInterestRate - 1));
}

export function calcPerPaymentPrincipal(payment, outstandingLoanBalance, perPaymentInterestRate) {
  return payment - outstandingLoanBalance * perPaymentInterestRate;
}

/**
 * Full amortization schedule for one loan.
 * loanDetails: { amount, interestRate, paymentFrequency, numberOfTerms }
 * paymentPerPeriod (optional): user-chosen payment instead of the
 * calculated amortized payment. The schedule then runs until the
 * balance is paid off — earlier for a larger payment, later for a
 * smaller one — with a smaller final payment. A payment that does
 * not cover interest never pays the loan off; the schedule is capped
 * at 100 years of payments and the balance remains.
 * Returns [{ amount, principal, interest, balance }, ...]
 */
export function amortizationSchedule(loanDetails, paymentPerPeriod) {
  const { amount, interestRate, paymentFrequency, numberOfTerms } = loanDetails;
  const totalNumberOfPayments = paymentFrequency * numberOfTerms;
  const perPaymentInterestRate = interestRate / paymentFrequency;
  const amortizedPayment = calcAmortizedPayment(amount, perPaymentInterestRate, totalNumberOfPayments);
  const chosenPayment = paymentPerPeriod ?? amortizedPayment;
  const maxPayments = paymentPerPeriod == null
    ? totalNumberOfPayments
    : paymentFrequency * 100;

  const payments = [];
  let outstandingLoanBalance = amount;
  for (let i = 0; i < maxPayments && outstandingLoanBalance > 0; i++) {
    const interest = outstandingLoanBalance * perPaymentInterestRate;
    // Final payment: only what is owed, when the chosen payment covers it.
    const paymentAmount = paymentPerPeriod != null
      ? Math.min(chosenPayment, outstandingLoanBalance + interest)
      : chosenPayment;
    const principal = paymentAmount - interest;
    const payment = {
      amount: paymentAmount,
      principal,
      interest,
      balance: Math.max(outstandingLoanBalance - principal, 0),
    };
    payments.push(payment);
    outstandingLoanBalance = payment.balance;
    if (paymentPerPeriod == null && i === totalNumberOfPayments - 1) break;
  }
  return payments;
}

// ---------------------------------------------------------------------------
// Validation (mirrors the Java validate() methods)
// ---------------------------------------------------------------------------

export function validateLoanDetails(details) {
  if (!details) return false;
  // Note: the Java original requires paymentFrequency > 1 and interestRate > 0.
  return !(
    details.paymentFrequency <= 1 ||
    details.amount <= 0 ||
    details.numberOfTerms < 1 ||
    details.interestRate <= 0
  );
}

export function validateLoanSegment(loan) {
  if (!loan || loan.label == null || loan.loanDetails == null) return false;
  if (loan.start < 0 || loan.end < 0 || loan.start > loan.end) return false;
  if (loan.paymentPerPeriod != null && !(loan.paymentPerPeriod > 0)) return false;
  return validateLoanDetails(loan.loanDetails);
}

export function validateRequest(request) {
  if (!request || !request.currentLoan || !request.refinanceLoan) return false;
  if ((request.takeNth ?? DEFAULT_TAKE_NTH) < MINIMUM_TAKE_NTH) return false;
  return validateLoanSegment(request.currentLoan) && validateLoanSegment(request.refinanceLoan);
}

// ---------------------------------------------------------------------------
// FinanceProjection
// ---------------------------------------------------------------------------

/**
 * Payments across loan segments in order: each segment contributes its
 * first (end - start) amortization payments.
 */
export function projectedPayments(loans) {
  const payments = [];
  for (const loan of loans) {
    const schedule = amortizationSchedule(loan.loanDetails, loan.paymentPerPeriod);
    payments.push(...schedule.slice(0, loan.end - loan.start));
  }
  return payments;
}

/**
 * Cumulative totals sampled every takeNth payment.
 * Each segment's upfront cost is added to the payment whose running
 * index equals the segment's start (the Java CostChecker behavior).
 * Returns [{ amount, principal, interest }, ...] in dollars.
 */
export function accumulatePayments(payments, loans, takeNth = DEFAULT_TAKE_NTH) {
  const results = [];
  let amountCents = 0;
  let principalCents = 0;
  let interestCents = 0;

  let loanIndex = 0;
  let currentLoan = loans.length > 0 ? loans[0] : null;

  for (let index = 0; index < payments.length; index++) {
    let cost = 0;
    if (currentLoan !== null && currentLoan.start === index) {
      cost = currentLoan.cost;
      loanIndex += 1;
      currentLoan = loanIndex < loans.length ? loans[loanIndex] : null;
    }
    const payment = payments[index];
    amountCents += roundHalfEvenCents(payment.amount + cost);
    principalCents += roundHalfEvenCents(payment.principal);
    interestCents += roundHalfEvenCents(payment.interest);

    // TakeNth: keep every takeNth entry (the takeNth, 2*takeNth, ...).
    if ((index + 1) % takeNth === 0) {
      results.push({
        amount: amountCents / 100,
        principal: principalCents / 100,
        interest: interestCents / 100,
      });
    }
  }
  return results;
}

/** Cumulative totals for a single loan over its full term. */
export function accumulationOnIndividualLoan(loan, takeNth = DEFAULT_TAKE_NTH) {
  return accumulatePayments(amortizationSchedule(loan.loanDetails, loan.paymentPerPeriod), [loan], takeNth);
}

/** Cumulative totals across the combined loan segments. */
export function combinedAccumulation(loans, takeNth = DEFAULT_TAKE_NTH) {
  return accumulatePayments(projectedPayments(loans), loans, takeNth);
}

// ---------------------------------------------------------------------------
// RefinanceProjectionHandler equivalent
// ---------------------------------------------------------------------------

/**
 * request: { takeNth, currentLoan, refinanceLoan }
 * where each loan is { label, start, end, cost, loanDetails }.
 * Returns { ok, currentLoanProjection, refinanceLoanProjection }.
 * currentLoanProjection: keeping the current loan for its full term.
 * refinanceLoanProjection: current loan until its end, then the refinance loan.
 */
export function refinanceProjection(request) {
  if (!validateRequest(request)) {
    return { ok: false, currentLoanProjection: null, refinanceLoanProjection: null };
  }
  const takeNth = request.takeNth ?? DEFAULT_TAKE_NTH;
  return {
    ok: true,
    currentLoanProjection: accumulationOnIndividualLoan(request.currentLoan, takeNth),
    refinanceLoanProjection: combinedAccumulation(
      [request.currentLoan, request.refinanceLoan],
      takeNth
    ),
  };
}

/**
 * Cumulative paid by month for both scenarios, aligned on time rather
 * than payment count, so loans with different payments-per-year
 * frequencies compare correctly. Each payment lands at its own time
 * (payment k of a loan with frequency f lands at month k * 12 / f);
 * the series entry for month m is the total of payments made by then.
 * The refinance scenario pays the current loan for refinanceAfter
 * payments, then the refinance loan from that month onward. Upfront
 * costs attach to each segment's first payment, as in the Java model.
 * Returns { keep, refinance } as [{ amount }, ...] indexed by month-1.
 */
export function cumulativeByMonth(currentLoan, refinanceLoan, refinanceAfter) {
  const segmentEvents = (loan, count, startMonth) => {
    const schedule = amortizationSchedule(loan.loanDetails, loan.paymentPerPeriod);
    const monthsPerPayment = 12 / loan.loanDetails.paymentFrequency;
    return schedule.slice(0, count).map((payment, i) => ({
      month: startMonth + (i + 1) * monthsPerPayment,
      amount: payment.amount + (i === 0 ? loan.cost : 0),
    }));
  };

  const currentSchedule = amortizationSchedule(
    currentLoan.loanDetails,
    currentLoan.paymentPerPeriod
  );
  const refinanceMonth =
    refinanceAfter * (12 / currentLoan.loanDetails.paymentFrequency);

  const keepEvents = segmentEvents(currentLoan, currentSchedule.length, 0);
  const refinanceEvents = [
    ...segmentEvents(currentLoan, refinanceAfter, 0),
    ...segmentEvents(
      refinanceLoan,
      amortizationSchedule(refinanceLoan.loanDetails, refinanceLoan.paymentPerPeriod).length,
      refinanceMonth
    ),
  ];

  const byMonth = (events) => {
    if (events.length === 0) return [];
    const lastMonth = Math.ceil(events[events.length - 1].month - 1e-9);
    const series = [];
    let cents = 0;
    let index = 0;
    for (let month = 1; month <= lastMonth; month++) {
      while (index < events.length && events[index].month <= month + 1e-9) {
        cents += roundHalfEvenCents(events[index].amount);
        index += 1;
      }
      series.push({ amount: cents / 100 });
    }
    return series;
  };

  return { keep: byMonth(keepEvents), refinance: byMonth(refinanceEvents) };
}
