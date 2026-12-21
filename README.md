# Good Plate

A private, mobile-friendly food journal for reflecting on a day of eating with type 2 diabetes. Entries and reviews persist in SQLite. **Jev makes the Good/Mixed/Room-to-improve decision using an explicit nutrition knowledge base; a separate chat model writes the explanation and advice.**

The browser only talks to this app. The server calls both models through the Sprite's connected OpenRouter gateway, so no API token is exposed to the client or stored in the app.

## Features

- Add, edit, and delete food and drink entries by day, time, and meal.
- **Search as you type**: separate foods with commas and the app suggests items you have logged before, ranked by how well they match, how often you log them, and how recently. Use ↑/↓ to highlight, Tab or Enter to add, Esc to dismiss.
- Entries are tidied on save (consistent Unicode, collapsed spaces, at most one blank line, no trailing commas) without changing what you wrote.
- Choose **All day (end-of-day recap)** to paste everything at once without assigning a fake mealtime. Jev treats it as a valid recap, not a meal eaten at midnight.
- Browse previous days and return to today.
- Request a **Jev decision** grounded in `knowledge.json`: **Good day**, **Mixed day**, or **Room to improve**.
- Get separate model-written wins, things to notice, practical next steps, and a cautious carbohydrate-pattern note.
- See exactly which decision model, advice model, and knowledge-base version produced each review.
- Detect when the food log changed after the last review.
- Store entries, review history, model name, and entry snapshots in SQLite.
- Authenticated Sprite web endpoint, same-origin API, restrictive security headers, and no third-party frontend assets.

The decision and advice are general education, not personalized medical advice.

## Run locally

Python 3.11+ is sufficient; there are no Python package dependencies.

```bash
python3 app.py
```

Open <http://localhost:8080>. Outside a Sprite, set `OPENROUTER_GATEWAY_URL` to an OpenRouter-compatible chat-completions endpoint. The app intentionally does not read an OpenRouter API key: on a Sprite it uses the credential-injecting gateway. For local AI testing, use a local authenticated proxy at that URL rather than putting a token in browser code.

Copy `.env.example` to `.env` (ignored by git) to keep local settings. Without a gateway configured the journal still works; only AI reviews are disabled.

Environment variables:

| Variable | Default |
| --- | --- |
| `HOST` | `0.0.0.0` |
| `PORT` | `8080` |
| `FOOD_LOG_DB` | `./data/food_log.db` |
| `OPENROUTER_GATEWAY_BASE` | *(unset — required for AI reviews)* Your Sprite's connected OpenRouter gateway base URL |
| `OPENROUTER_GATEWAY_URL` | Chat-completions endpoint (overrides the base-derived URL) |
| `OPENROUTER_MODEL` | `openai/gpt-4o-mini` (advice) |
| `JEV_GATEWAY_URL` | Decisions endpoint (overrides the base-derived URL) |
| `JEV_MODEL` | `typesafe/jev-1.14` (decision) |

## Food suggestions

`GET /api/foods?q=<text>` returns up to 8 past food items. Each saved entry is split into items on commas, semicolons, and line breaks; bullets, list numbers, and meal labels such as `Lunch:` are dropped, so `Lunch: turkey sandwich, iced tea` yields `turkey sandwich` and `iced tea`. Items match case- and punctuation-insensitively (`whole-grain toast` = `Whole Grain Toast`), and the most recent spelling is shown. Suggestions come from your existing entries, so editing or deleting an entry updates them automatically; there is nothing extra to migrate.

## Decision and advice are separate

`knowledge.json` contains the food principles and the criteria for all three verdicts. The app sends those criteria to Jev's Decisions API along with the day's entries. The chat model receives Jev's verdict and writes only the headline, summary, and advice; it cannot return or override the stored verdict. Both model names and the knowledge-base version are saved with every review.

Edit `knowledge.json` to change what "our knowledge" means. Keep the three verdict keys intact, update the version, and restart the service. Existing reviews retain the version that produced them. Version `2026.12.1` explicitly treats all-day recaps as valid and does not require exact meal times.

## Test

```bash
python3 -m unittest discover -s tests -v
```

## Security

The app has **no built-in authentication**. On a Sprite, it relies on the Sprite's authenticated web endpoint. If you run it anywhere else, bind it to `127.0.0.1` (`HOST=127.0.0.1`) or put it behind an authenticating reverse proxy; otherwise anyone who can reach the port can read and change your food log.

## Data

By default the database lives at `./data/food_log.db` (override with `FOOD_LOG_DB`); the `data/` directory is git-ignored. SQLite WAL mode is enabled. Back up the database while the service is stopped, or use SQLite's online backup support for a consistent copy.

## Deployment

On a Sprite, run the app as the authenticated `http` service on port 8080 with `OPENROUTER_GATEWAY_BASE` set in the service environment:

```bash
/.sprite/bin/sprite-env services restart http
/.sprite/bin/sprite-env services logs http --lines 100
/.sprite/bin/sprite-env services get http
```

## License

[MIT](LICENSE)
