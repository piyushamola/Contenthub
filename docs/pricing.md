# Celebration pricing

Open **Content Manager → Collection Types → Currency pricing** and select the
currency you want to edit. For Firefly Garden, `fireflyPrice` is the amount
charged and `fireflyOriginalPrice` is the optional crossed-out amount.
Enter major currency units with at most two decimal places. For example,
`99` on the INR entry means ₹99 and `5` on the USD entry means US$5.

When a Firefly current price is set on a currency entry, both Firefly fields
on that entry take precedence. Leave its original field blank to hide the
comparison. Existing entries can leave both new fields blank to keep their
fallback prices. Visitors in a market without a configured Firefly price
outside India use the USD price.

The **Premium pricing** single type supplies these fallback fields.

| Product/region | Current field | Default | Optional original field |
| --- | --- | --- | --- |
| Standard Premium, India | `indiaPriceRupees` | 9 | `indiaOriginalPriceRupees` |
| Standard Premium, other countries | `otherCountriesPriceUsd` | 1 | `otherCountriesOriginalPriceUsd` |
| Birthday Story, India | `storyIndiaPriceRupees` | 36 | `storyIndiaOriginalPriceRupees` |
| Birthday Story, other countries | `storyOtherCountriesPriceUsd` | 5 | `storyOtherCountriesOriginalPriceUsd` |
| Firefly Garden, India | `fireflyGardenIndiaPriceRupees` | 99 | `fireflyGardenIndiaOriginalPriceRupees` |
| Firefly Garden, other countries | `fireflyGardenOtherCountriesPriceUsd` | 5 | `fireflyGardenOtherCountriesOriginalPriceUsd` |

## Firefly Garden and legacy purchases

Firefly Garden defaults to ₹99 and US$5 when its currency and legacy fallback
fields are unset.
An invalid stored price returns HTTP 503 when creating a new order. A pending
order keeps its recorded amount and currency. A completed Firefly Garden has a
paid page. Birthday Story PDF and video are separate entitlements.

Deploy Contenthub before the frontend that requests Firefly Garden. The
Contenthub release adds the optional `storyPresentation` field to the
celebration schema. A Story without this field uses the Birthday Story
presentation. Both paid presentations use the same signed Razorpay
confirmation and refund flow.

New Standard Premium purchase attempts return HTTP 410. Existing pending
orders can still be resumed by their purchase ID, and existing payments
continue through the original confirmation, status and refund endpoints.

## Current and original amounts

Current prices are the charged amounts. Each optional original is a comparison
price for that same product and currency and has no default. Use it only for
a truthful original-price comparison. The service includes it only when it is
positive, safe to convert to minor units, has at most two decimal places and
is strictly greater than the corresponding current price. Missing, malformed,
nonpositive, unsafe, equal, lower or overprecision originals produce no sale
comparison and do not block an otherwise valid current-price checkout.

CMS Save may accept extra original decimal places; the service ignores that
comparison rather than rounding it into a sale. Optional-display fallback is
separate from invalid current prices, which must not create invalid orders.
No percentage is stored. The frontend computes
`Math.round((original - current) / original * 100)`, using whole-percent labels.
A positive charge rounding to 100% displays **Over 99% off**; a rounded zero
omits the percentage badge. A valid original/current comparison can still
appear without a percentage badge.

## API and checkout contract

These Contenthub endpoints use the existing server API-token payment access
scope; they are consumed by Next's server layer:

| Endpoint | Result |
| --- | --- |
| `GET /api/celebration-payments/pricing` | Standard `INR`, `USD`, `originalINR`, `originalUSD` |
| `GET /api/celebration-payments/pricing?product=story` | Story values with the same keys |
| `GET /api/celebration-payments/pricing?product=story&presentation=firefly-garden` | Firefly Garden values with the same keys |
| `GET /api/celebration-payments/access/:slug` | The celebration's authoritative billing quote and existing access fields; optional `originalAmountPaise` is display metadata |

API amounts are **minor units**: paise for INR and cents for USD. Thus ₹9 is
`900` and US$1.25 is `125`. `originalINR`/`originalUSD` are numbers or `null`;
older responses without them still mean no comparison. Access metadata
`originalAmountPaise` uses the quote's currency, including cents for USD
despite its field name. It never replaces `amountPaise` as the charge.

The access quote preserves the celebration's saved billing country. Next
reuses that uncached quote for Standard and Story payment dialogs rather than
replacing it with the visitor's market price. Public offers and builder entry
prices use the visitor's market and can differ when a creator travels. A
pending Story order remains quoted in its recorded currency and amount.
For legacy records without a valid saved country, the token-scoped backend
access endpoint accepts an optional `?country=XX` fallback. Next derives it
from its trusted visitor-country header and ignores a browser-supplied country
query. A valid saved country and any pending Story order take precedence;
malformed fallback values are ignored.
New orders use the current backend price; existing orders retain their saved
amount and currency after current or original price edits. A changed
current-price quote must be refreshed before payment rather than silently
charging another amount. Price metadata does not change ownership,
publication, entitlements or expiry.

## Deployment and price edits

1. Deploy the additive backend schema/service changes before the matching
   frontend and restart Strapi. Existing price records need no fabricated
   originals or order repricing.
2. Enter the desired current and optional original amounts for each product
   and region. The singleton has `draftAndPublish: false`: use **Save**, with
   no separate Publish step.
3. After saving Birthday Story or legacy Standard prices, the authenticated
   `POST /api/revalidate` clears their public price cache, including any removed
   comparison price. Use `x-revalidate-secret` matching the frontend's
   `REVALIDATE_SECRET` and JSON `{"model":"premium-pricing"}`. Firefly Garden
   prices are read on every request.

Backend access/order reads remain uncached and independent of this public
cache. The [frontend setup](../../birthday-celebration/README-STRAPI-SETUP.md#standard-premium-and-birthday-story-pricing)
contains the webhook example and token/environment setup. The
[October 17 handoff](../../birthday-celebration/docs/2026-10-17-configurable-pricing.md)
connects both repositories' coverage and manual deployment checks.

## Coverage status

`tests/premium-pricing.test.js` and `tests/payment-regression.test.js` cover
conversion, optional-original eligibility, both products/currencies and
saved-order quotes. `scripts/test-birthday-story.cjs` and
`tests/helpers/premium-pricing-regression.cjs` add real Strapi persistence,
HTTP response and Story checkout coverage; the latter runs through the
existing HTTP integration helper. `scripts/test-regression-server.cjs`
covers the disposable launcher's token-protected mock-only pricing controls.
The same HTTP gate covers retired Standard checkout and legacy order retries.
`tests/helpers/firefly-garden-regression.cjs` covers Firefly pricing,
ownership, photo validation, amount checks, capture, prefill and refund.
The sibling frontend adds unit, browser/API and real-stack coverage listed
in its handoff and NAV-03/PRICE-01–14 catalog cases.

On November 23, `npm run test:unit -- premium-pricing` and
`npm run test:integration` passed on Node 22.23.4. The integration suite
created the singleton with its defaults, saved both Firefly fields, rejected
invalid amounts, and verified the pending order kept its original amount.
The tests used disposable SQLite and a mock payment provider.
