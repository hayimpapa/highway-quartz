# Highway Hitchhiker

A retro browser remake of the 1980s Radio Shack LCD handheld game **"Highway."**
Drive down a five-lane highway, dodge obstacles, and ferry a hitchhiker from the
curb to the bus stop for points.

Built with **React + Vite**, **Tailwind CSS**, and hand-rolled **Canvas 2D**
rendering — no game-engine libraries. It's a single, well-organized component
with a clean split between game logic (the update loop) and rendering (canvas
draw calls), driven by `requestAnimationFrame`. Fully client-side; high scores
live in `localStorage`.

## How to play

- **Steer:** `←` / `→`, `A` / `D`, or tap / swipe the left and right sides of the
  screen (on-screen `◀ ▶` buttons work too).
- **Dodge** the dogs, logs, and barricades that appear in the three middle lanes.
- **Pick up** the hitchhiker who waits in the **far-left** lane, then **drop her
  off** at the **bus stop** in the **far-right** lane for points.
- Every **3 successful fares** triggers a **gas-station bonus round** — a slot
  machine. Tap / press **Space** (or the on-screen **STOP** button) to stop each
  of the three reels; matching symbols pay out bonus points.
- The road speeds up over time and after each bonus round.
- **3 crashes** ends the run. Your best score is saved locally.

## Develop

```bash
npm install
npm run dev       # start the dev server
npm run build     # production build to dist/
npm run preview   # preview the production build
```

## Project layout

- `src/HighwayHitchhiker.jsx` — the whole game: constants + helpers, a small
  WebAudio sound module, the game-logic layer (`updateGame` and spawners), the
  rendering layer (`drawGame` and `draw*` helpers), and the React component that
  wires input, the game loop, the HUD, and the start / game-over overlays.
- `src/main.jsx`, `src/index.css` — app entry and Tailwind styles.
