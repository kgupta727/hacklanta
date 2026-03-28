# The House

The House is a Next.js app that evaluates user decisions like a casino hand, returns probabilistic odds, and runs narrative timeline simulations with generated visuals.

## Features

- Single and parlay decision modes
- Streaming dealer verdicts from `/api/bet`
- Brutal mode toggle for harsher dealer narration
- Timeline simulations with tap-to-advance beats
- Scenario injection and chaos mode branch generation
- Beat image generation with AI providers and deterministic fallback visuals

## Tech Stack

- Next.js 14 (App Router)
- React 18
- TypeScript
- Tailwind + custom CSS
- OpenAI + Gemini APIs

## Requirements

- Node.js 18+
- npm 9+

## Environment Variables

Create a `.env.local` file in the project root.

```env
OPENAI_API_KEY=your_openai_key
GEMINI_API_KEY=your_gemini_key
```

Notes:

- `OPENAI_API_KEY` is required for decision, simulation, scenario, and chaos generation.
- `GEMINI_API_KEY` is optional but recommended for image generation fallback diversity.
- `.env.example` includes the expected keys.

## Run Locally

Install dependencies:

```bash
npm install
```

Start dev server:

```bash
npm run dev
```

Build production bundle:

```bash
npm run build
```

Run lint:

```bash
npm run lint
```

## Project Structure

```text
app/
	api/
		bet/
		simulate/
		inject-scenario/
		chaos/
		generate-image/
		parlay/
		bookkeeper/
		recalculate/
	globals.css
	layout.tsx
	page.tsx
lib/
	houseEngine.ts
```

## API Routes

- `POST /api/bet`: streams dealer verdict JSON text chunks
- `POST /api/simulate`: returns timeline beats, final line, and odds shift
- `POST /api/inject-scenario`: recalculates continuation branch
- `POST /api/chaos`: applies abrupt variable and branch recalculation
- `POST /api/generate-image`: returns image data URI for each beat
- `POST /api/parlay`: compares two bets side-by-side
- `POST /api/bookkeeper`: structured factor extraction
- `POST /api/recalculate`: recalculates odds from modifiers

## Known Behavior

- Simulations advance by user tap per beat.
- If AI image providers fail or timeout, fallback visuals are generated to avoid blank frames.
- Brutal mode affects verdict, simulation, scenario, and chaos narration paths.

## Troubleshooting

If UI behavior looks stale after backend route changes:

1. Stop the dev server.
2. Start it again with `npm run dev`.
3. Re-run a fresh bet instead of replaying an old result.

If image generation appears missing:

- Confirm API keys are present in `.env.local`.
- Check terminal output for route errors.
- Ensure network allows outbound calls to OpenAI and Google APIs.

## License

Private project. Add a license file if you plan to distribute.
