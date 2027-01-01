# canis-refi (static web)

Loan amortization calculation for refinancing — now entirely client-side.
No server, no Lambda, no build step.

Open `index.html` in a browser (or serve the folder with any static host,
e.g. GitHub Pages). Enter the current loan and the refinance loan; the page
projects cumulative payments for keeping the current loan versus
refinancing, with a chart, a per-period table, and the break-even period.

## Layout

- `index.html` — page and input form
- `styles.css` — styling (light/dark aware)
- `js/core.js` — the calculation engine, ported from the original Java
  (`LoanAmortization`, `FinanceProjection`, `RefinanceProjectionHandler`)
- `js/app.js` — form handling, summary, chart, table
- `test/core.test.js` — the original Java unit tests ported to Node,
  using the same `MockedLoans` fixtures and expected values

## Tests

```
node --test
```

## Notes on the port

Semantics match the Java implementation, including:

- each segment contributes its first `end - start` amortization payments;
- upfront loan costs are added at the payment whose running index equals
  the segment's `start`;
- cumulative totals round each payment to cents (half-even) before summing;
- validation requires positive amount/rate/term, `paymentFrequency > 1`,
  `start <= end`, and `takeNth >= 1`.

The default form values are the sample payload from the original README:
$500k at 3.5% refinanced at period 70 into $440k at 3.0%.
