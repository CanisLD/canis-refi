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
 * Returns [{ amount, principal, interest, balance }, ...]
 */
export function amortizationSchedule(loanDetails) {
  const { amount, interestRate, paymentFrequency, numberOfTerms } = loanDetails;
  const totalNumberOfPayments = paymentFrequency * numberOfTerms;
  const perPaymentInterestRate = interestRate / paymentFrequency;
  const amortizedPayment = calcAmortizedPayment(amount, perPaymentInterestRate, totalNumberOfPayments);

  const payments = [];
  let outstandingLoanBalance = amount;
  for (let i = 0; i < totalNumberOfPayments; i++) {
    const principal = calcPerPaymentPrincipal(amortizedPayment, outstandingLoanBalance, perPaymentInterestRate);
    const payment = {
      amount: amortizedPayment,
      principal,
      interest: amortizedPayment - principal,
      balance: outstandingLoanBalance - principal,
    };
    payments.push(payment);
    outstandingLoanBalance = payment.balance;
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
    const schedule = amortizationSchedule(loan.loanDetails);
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
  return accumulatePayments(amortizationSchedule(loan.loanDetails), [loan], takeNth);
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
