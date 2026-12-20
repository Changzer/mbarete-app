# Order freight estimates (订单运费估算)

Freight is estimated on the whole order, not while registering one product.
The product form retains carton measurements, HS/NCM, destination and checked
import-duty references. It no longer calculates a per-piece freight share or a
product + freight + duty subtotal.

## Calculation

The order builder sums the current cart. A saved order uses its line snapshots,
including factory packing corrections. Later catalog edits cannot silently
rewrite an old order's freight basis.

- **Sea LCL:** chargeable CBM is the greater of total CBM and the quote's
  minimum billable CBM. Freight is rate × chargeable CBM.
- **Sea FCL:** freight is the whole-container rate × the chosen container
  count. Usable capacity is shown separately; the rate is not divided across
  an assumed full container.
- **Air:** volumetric weight is total CBM × 1,000,000 ÷ the visible volumetric
  divisor (6000 by default). Chargeable weight is the greatest of gross weight,
  volumetric weight and minimum billable kilograms.
- **Flat:** the forwarder's fixed shipment quote is the freight base.

A minimum freight charge applies after the rate calculation where supported;
additional fixed charges are added last. The original quote currency is always
kept. Conversion to the order currency uses the snapshot's exchange rates and
stays unknown when no reliable rate exists, never zero.

Missing volume or weight is identified explicitly. A rate that needs the
missing figure has no total; a partial shipment must not look like free
freight. Piece-derived carton estimates remain labelled. FCL capacity warnings
are not an automated loading plan.

## Entry and history

Quotes are entered directly in the new/edit order builder or the saved order
page. Settings is a read-only quote history. The latest effective quote for a
destination and mode can prefill another order; future quotes stay scheduled.

Saving appends a reusable `shipping_rates` row when the quote changes and an
`order_freight_estimates` snapshot. Each snapshot records:

- quote, route, pricing basis and effective date;
- cartons, CBM, gross weight and missing-measurement flags;
- chargeable amount, original and converted currencies, and exchange rates;
- order version, author and timestamp.

Snapshots are append-only. Editing a quote creates a revision rather than
rewriting history. Quantity edits, deliberate catalog refreshes and factory
packing corrections recalculate the current quote against the revised order
and retain the preceding snapshot. Existing orders are not backfilled with
invented estimates.

The tenant ZIP includes both quote and order-snapshot data. Full backups
discover the tables automatically. Migration `0048` preserves old LCL/FCL
quotes, converting the former `per_40hq` label to a whole-container quote.

## Estimate versus actual money

An estimate does not change the proforma, goods grand total, client balance or
profit calculation. It creates no expense, payment or cash transaction.
Actual freight remains in **Expenses → Freight**, with its spent date, exchange
rates and receipt. The saved order shows recorded actual freight separately
from the estimate. A general client payment is not labelled as freight without
an explicit allocation.

Insurance, duties and local delivery are excluded unless included in the
quote's fixed charges. Freight is not allocated back into catalog products.

## Verification

Unit tests cover whole-order LCL, minimums, fixed charges, FCL capacity,
air chargeable weight, flat quotes, missing measurements, currency failures,
and reusable-quote effective dates. Migration tests cover fresh and upgraded
databases and tenant isolation. Browser coverage exercises order creation,
quote revisions, immutable snapshots, packing recalculation, actual-expense
separation, unchanged proforma totals, product duty capture and phone layouts.
