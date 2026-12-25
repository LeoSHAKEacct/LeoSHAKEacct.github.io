# Angel's paradise checkout: setup

A customer pays on Stripe. Stripe then tells the checkout server, which places the order with CJ and pays it from your CJ balance. CJ ships it to the customer.

Do every step in **test mode** first (Stripe's test keys), place one test order, then switch to live keys.

## 1. CJ API key
CJ: **My CJ > Authorization > API**. Generate a key and keep it for step 3. Top up your CJ balance so orders can be paid automatically.

## 2. Put the server on Cloudflare (free)
1. Sign up at cloudflare.com, then go to **Workers & Pages > Create > Create Worker**. Name it `angels-paradise` and deploy.
2. Click **Edit code**, delete everything, paste all of `worker.js` from this folder, and click **Deploy**.
3. Copy the worker's address. It looks like `https://angels-paradise.YOURNAME.workers.dev`.

## 3. Secrets (never paste these into a chat)
In the worker: **Settings > Variables and secrets > Add**, type **Secret**:

| Name | Where it comes from |
|---|---|
| `STRIPE_SECRET_KEY` | Stripe > Developers > API keys > Secret key (`sk_test_...`, later `sk_live_...`) |
| `STRIPE_WEBHOOK_SECRET` | From step 4 (`whsec_...`) |
| `CJ_API_KEY` | From step 1 |
| `ADMIN_KEY` | A long password you make up |

## 4. Stripe webhook
Stripe > Developers > **Webhooks > Add endpoint**:
- URL: `<worker address>/webhook`
- Events: `checkout.session.completed` and `checkout.session.async_payment_succeeded`

Copy the signing secret into `STRIPE_WEBHOOK_SECRET`.

Also turn on Stripe > Settings > **Customer emails > Successful payments**, so customers get a receipt.

## 5. Check the CJ variants
Open `<worker address>/check?key=<your ADMIN_KEY>`. Every line should say **OK**. A **PROBLEM** line means the colour word in `CATALOG` in `worker.js` doesn't match CJ's name. The `cj_variants` list shows CJ's real names; change the word, then deploy again.

## 6. Prices
In `worker.js`, set each `price` in cents (`3900` = $39.00) and deploy. Prices on the site come from here, so they're always the same as what Stripe charges.

## 7. Connect the site
In `angels-paradise/index.html`, set `const SHOP_API='<worker address>';` (no slash at the end). The bag then shows prices and a Checkout button.

## When something goes wrong
- Each paid order gets a note in Stripe (Payments > the payment > Metadata): `cj_order` holds the CJ order number.
- `cj_error` means the order couldn't be placed automatically. Place it by hand in CJ.
- If your CJ balance is too low, the order is created in CJ but unpaid. Pay it there.
- Refunds are made in Stripe. Cancel the CJ order yourself if it hasn't shipped.
