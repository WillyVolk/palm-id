# Free tries for Palm ID

This small Cloudflare Worker lets people use Palm ID without an API key. It holds the key, so the key never reaches a visitor's browser.

**What it costs you.** Cloudflare's free plan is enough. Each identification costs your Anthropic account about 3 to 4 cents, or up to about 9 with three photos and a long answer. The caps below stop it at 30 requests a day, so the worst case is about $2.70 a day.

**What stops abuse.** The browser can send only photos or a palm question. The worker sets the prompt, the model and the reply length. Each visitor gets 5 requests a day and everyone together gets 30. Follow-up questions count too.

## Set it up once

1. In the [Anthropic Console](https://console.anthropic.com), make a new key just for this. Use prepaid credit with auto-reload **off**. That is the hard limit if anything else fails.
2. From this folder:

   ```bash
   npm install
   npx wrangler login
   npx wrangler deploy
   npx wrangler secret put ANTHROPIC_API_KEY   # paste the key when asked
   ```

3. `deploy` prints an address like `https://palm-id.yourname.workers.dev`. Paste it into `FREE_API_URL` in `index.html`, add 1 to both version numbers in `sw.js`, and push.

If you forked this, change `ALLOWED_ORIGIN` in `wrangler.toml` to your site's address first.

## Change the limits or switch it off

Edit `PER_VISITOR_DAILY` and `TOTAL_DAILY` in `wrangler.toml` and run `npx wrangler deploy`. Set `TOTAL_DAILY` to `"0"` to switch it off. People can still use their own key.

## Privacy

Photos pass through to Anthropic and are not stored here. To count tries, the worker keeps a visitor's IP address for the day and deletes it on the next day's first request.

## Tests

`npm test`
