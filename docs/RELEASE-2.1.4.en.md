# AI Buddy 2.1.4

## Check your connection after an Antigravity update

AI Buddy checks the Google signature, protocol support and permission settings of your installed Antigravity CLI. Compatible updates can keep working without a version pin. Changes to the executable trigger a fresh check, even when the version stays the same.

1. Sign in to the official Antigravity CLI on Windows x64 with a personal Google AI Ultra plan. Turn off **Use AI Credits** in `/config`.
2. Open **AI Connections → Local AI → Local Antigravity** and check the connection without sending a message. Review the CLI version, plan, model and available quota before saving.
3. If your model is no longer available, choose another one manually. AI Buddy pauses sending if it cannot verify the subscription, quota, permissions or credit settings. It never retries automatically, switches models or falls back to an API. Check Google for actual usage and charges.

## Character chats and manual groups

When Google needs a new check, characters individually assigned to local Codex can still reply in private chats. Turning online chat off stops all connections.

In a manual group, the Google character gets one chance to reply first after you send a message or advance an idle group once. If the connection needs verification, the group pauses that turn to preserve the speaking order.

## Historical usage and cost estimates

- AI Buddy can now calculate total input for older Claude records that omitted it when input, cache reads, cache writes and output add up to the recorded total. Zero-usage placeholders no longer prompt for pricing or attribution.
- AI Buddy recognizes Claude one-hour cache writes and Gemini reasoning labels. You can edit a matching rate directly and limit attribution rules by source, model and date.
- If a log omits the service platform, AI Buddy can still estimate costs using the model’s API reference rate. Matching custom rates take priority. You can also use API rates to estimate the value of subscription usage. Check your provider’s bill for actual charges.
- **Partial estimates** show known subtotals and missing items separately. They count toward neither the estimated total nor full coverage. When setting prices, leave unknown cache rates blank. Enter 0 only for free usage.

## Update

Check for updates under **General Settings → Local Installation**, or back up your data and select your existing installation folder in the [Windows x64 installer](https://github.com/lXiaoSel1/AI-Buddy/releases/download/v2.1.4/AI-Buddy-Setup-2.1.4-win-x64.exe). [Local voice 1.0.7](https://github.com/lXiaoSel1/AI-Buddy-Voice/releases/tag/v1.0.7) remains a separate download. You can keep your existing voice installation.
