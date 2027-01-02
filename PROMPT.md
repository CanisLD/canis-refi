# Prompt: build "Should I refi?"

Use this prompt with Muse (or another coding agent) to recreate this
project from scratch, or to brief it on the current implementation
before asking for changes.

---

Build a static, client-side web page titled **"Should I refi?"** that
compares keeping a current loan against refinancing it partway
through. No server, no build step, no dependencies: plain HTML, CSS,
and JavaScript modules that run by opening `index.html` or from any
static host (it is deployed on GitHub Pages). Structure:

- `index.html` — page and input form
- `styles.css` — styling, light/dark aware via `prefers-color-scheme`
- `js/core.js` — pure calculation engine, no DOM
- `js/app.js` — form handling, summary, charts, tables
- `test/core.test.js` — Node tests (`node --test`), no test framework
  beyond `node:test` and `node:assert/strict`

## Inputs

Two loan sections and a display section. Field order matters.

**Current loan:** Label (default "Original Loan A"), Amount ($500,000),
Interest rate %/year (3.5), Payments per year (12), Term years (30),
Payment per period, Upfront cost ($0).

**Refinance loan:** Label ("Refinance Loan B"), Refinance after
(periods, 70), Amount, Interest rate (3.0), Payments per year (12),
Term years (30), Payment per period, Upfront cost ($0).

**Display:** Show every Nth month (12).

There are no start/end period fields. They are derived: the current
loan runs from month 0 to the refinance point; the refinance loan
runs from there until its schedule pays off.

## Calculated defaults and field behavior

Three fields have calculated defaults, all following the same pattern:

- Each loan's **Payment per period** defaults to its calculated
  amortized payment ($2,245.22 / $1,850.80 with the sample inputs).
- The **Refinance amount** defaults to the current loan's remaining
  balance at the refinance point ($438,989.99 after 70 payments).

Pattern: the calculated value is shown as the suggested input
(placeholder). Until the user edits the field, its value tracks the
calculated value as other inputs change. Once edited, the user's
value stands. An emptied field stays empty and is marked invalid
(red border, `aria-invalid`, an error line naming the suggested
value) so it can be retyped; the last valid results stay on screen
until a value is entered. When empty, a "Use suggested $X" button
appears under the field, and Tab or Enter in the empty field accepts
the suggestion (Tab then moves on as usual). Accepting the suggestion
returns the field to tracking the calculated value.

Updates are live, debounced 250ms after the last keystroke so
mid-typing states never render. There is no Apply button.

## Calculations

- Amortized payment: `P * (r * (1+r)^n) / ((1+r)^n - 1)` where `r` is
  the per-payment rate and `n` the total number of payments.
- A chosen payment per period overrides the calculated one. The
  schedule then runs until the balance is paid off — earlier for a
  larger payment, later for a smaller one — with a smaller final
  payment. A payment that does not cover interest never pays the loan
  off; cap the schedule at 100 years of payments with the balance
  remaining.
- Cumulative totals round each payment to cents, half-even
  (banker's rounding), before summing.
- Upfront costs attach to each segment's first payment.
- **Align scenarios on time, not payment count**, so loans with
  different payments-per-year frequencies compare correctly. Payment
  *k* of a loan paying *f* times a year lands at month *k × 12 / f*.
  Build cumulative-paid series by month for both scenarios; the
  difference at any month is cumulative refinance minus cumulative
  keep at that same month. The refinance point in months is
  `refinanceAfter × 12 / currentFrequency`. At equal frequencies this
  must reproduce plain per-period accumulation exactly.
- Validation: amount, rate, term, and any chosen payment must be
  positive; payments per year must be more than 1; sampling interval
  at least 1. Invalid input shows an error and clears results
  (except the empty-suggested-field case above, which holds them).

## Output

**Summary cards:** current loan payment, refinance payment, total if
you keep (full term), total if you refinance (both segments). Totals
come from the full unsampled series, never from a sampled point.

**Cumulative graph** (canvas): cumulative paid vs months paid for
both scenarios, per month unsampled, with the gap between the lines
shaded. Dotted horizontal guides run from the y-axis to each final
cumulative payment, with the exact totals labeled in color on the
axis (labels nudge apart when totals are close). A dashed vertical
line marks the refinance point with a white dot. Annotations sit in
the lower right, clear of the lines, color-coded: refinance point
with amount already paid (white text and dot, subtle shadow so it
reads on light backgrounds), keep payoff month and total, refinance
payoff month and total. Hover shows a crosshair with month, both
cumulative amounts, and the difference.

**Difference panel** (canvas, directly below, same x-axis):
refinance minus keep cumulative by month, bold zero line, shading
below zero in the refinance color ("refinance ahead") and above in
the keep color ("keep ahead"), final difference annotated. Hover
crosshair is synced across both panels.

**Tables**, behind three tabs — Comparison, Original loan
amortization, Refinanced loan amortization — in a scrollable panel
with sticky header:

- Comparison: Month, keep cumulative, refinance cumulative,
  difference (negative values styled). Sampled every Nth month,
  always including the final month even when the horizon is not a
  multiple of the interval. Each column carries its final cumulative
  value past payoff, so the difference is shown until both terms end.
- Amortization tabs: full schedule per loan over its own term —
  Period, Payment, Interest, Principal, Remaining balance — with
  totals in the footer.

## Labeling rules (important)

Use neutral descriptive labels only. Do **not** add a "break-even"
marker or card: with no upfront cost, cumulative refinance payments
drop below keep payments in the first month after refinancing, which
is not break-even, and cumulative paid alone ignores the remaining
balance and continued payments. Do **not** label the widest
cumulative gap "max savings": it occurs when the original loan would
have ended while the refinance loan still requires years of payments.
Show each total beside its horizon so a lower payment over a longer
term is not read as a lower cost.

## Tests

Port-style tests with fixed fixtures: a $500k / 3.5% / 30yr loan
(payment $2,245.22; first payment principal $786.89, interest
$1,458.33, balance $499,213.11) and a $440k / 3.0% refinance
(payment $1,855.06). Cover: schedule values and length, the
segment transition, chosen-payment override (larger pays off early
with less total interest, smaller extends past term, default
unchanged), validation rejecting a non-positive chosen payment,
month alignment with a quarterly refinance loan (horizon still ends
month 430, scenarios identical up to the refinance point, steps only
every 3 months), and month alignment matching per-period
accumulation at equal frequencies.

## History

This began as a Java 11 AWS Lambda behind API Gateway
(`LoanAmortization`, `FinanceProjection`,
`RefinanceProjectionHandler`); the static version preserves its
semantics, rounding, and validation, and its tests were ported from
the Java tests with the same fixtures. The old pull request with the
Java implementation is kept untouched for reference.
