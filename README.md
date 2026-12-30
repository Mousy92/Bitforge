# BitForge

A **BitCraft build & crafting planner**. Add the buildings and items you want,
and BitForge expands every recipe down to raw materials, totals everything up,
and **divides the whole list by the profession** that makes or gathers each thing —
so each crafter knows exactly what to produce. Then share the entire plan with a
single link.

No accounts, no backend. A build lives entirely inside its share link, so the
whole thing is a static site you can host anywhere (your own domain, Cloudflare
Pages, Netlify, Vercel, GitHub Pages…).

## Why

Most BitCraft tools sort a crafting list *by item*, page by page — you end up
hunting through sub-lists to figure out what a Carpenter actually needs to make.
BitForge compiles **one consolidated shopping list and groups it by skill**:

```
Forestry    240  Rough Wood Log
Foraging    200  Rough Plant Fiber     @ Foraging Station
              2  Rough Plant Roots
Carpentry    80  Rough Plank           @ Carpentry Station
             80  Rough Stripped Wood   @ Carpentry Station
              4  Rough Timber          @ Carpentry Station
Tailoring     5  Rough Spool Of Thread @ Tailoring Station
```

## Features

- **Search & add** any of ~875 constructable buildings or ~9,000 items.
- **Recursive material rollup** — expands intermediate crafts down to gatherables.
- **Grouped by profession**, gathering skills first, with per-skill progress bars.
- **Crafting-station hints** (`@ Carpentry Station`) so you know where to make each item.
- **Multiple recipes?** Pick which one to use per item; the plan recomputes live.
- **Progress tracking** — check things off as you gather; saved per build on your device.
- **Shareable link** — the full build is compressed into the URL. Also exports a short code.
- **Copy as text** for pasting into Discord.
- **Planner** — one tab with two lists: **My build** (kept in the link, shareable,
  can become a shared checklist) and a **Quick list** scratch pad kept on this
  device. **Add a tier's stations** drops one of each crafting station for a tier
  into either list (this replaces the old Quick Craft and Upgrade Planner tabs).
- **Upgrade Books** — what the Settlement Research codexes for a town upgrade need, one
  book per tier (town T(n) takes the T(n-1) books), for however many codexes you need.
  Each book shows need / have / still need for the Scholar items (ink, pages, journals,
  each research book, the codex), the refining supply totals (bricks, firesand…) and the
  raw materials. Pull your claim storage and the Have column fills in, netting everything below.
- **Shared checklists** — turn a build into one link your crew can tick off together.
  Everyone sees the same progress (and who marked what). Needs the optional D1
  database below; the rest of the site works without it.

## Data

Game data comes from the community
[BitCraft_GameData](https://github.com/BitCraftToolBox/BitCraft_GameData)
project (`cereal/cs` branch), preprocessed into a slim snapshot the browser can
load (~2.2 MB, ~350 KB gzipped). The preprocessor:

- merges the item and cargo namespaces and self-heals cross-namespace references;
- strips reciprocal **pack/unpack recipes** (e.g. logs ⇄ log package) that would
  otherwise create infinite cycles and double-counted totals, rewriting all
  material references into base gather units;
- tags each raw material with a best-effort gathering profession.

### Refreshing the data

```bash
# Clone the game data (cereal/cs branch) somewhere, then:
GAMEDATA_DIR=/path/to/BitCraft_GameData/static npm run data
```

This regenerates `public/data/gamedata.json`. Commit the result to ship an update.

> Not affiliated with Clockwork Labs. The game devs have noted that publicly
> queryable data access may change over time, which is why BitForge ships a
> static snapshot rather than depending on a live API at runtime.

## Develop

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # -> dist/ (static, deploy anywhere)
npm run preview
```

## Deploy

It's a static site with hash-based state, so no SPA rewrite rules are needed.
Point any static host at `dist/`.

### Cloudflare Pages (recommended)

1. In the Cloudflare dashboard: **Workers & Pages → Create → Pages → Connect to Git**
   and pick the `bitforge` repo.
2. Build settings:
   - **Framework preset:** none / Vite
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
3. Deploy. Every push to the default branch auto-builds and publishes.

**Custom domain:** in the Pages project → **Custom domains → Set up a domain**,
enter your domain (or a subdomain like `bitforge.yourdomain.com`). If the domain's
DNS is already on Cloudflare, it wires up automatically; otherwise follow the CNAME
instructions it shows. The included `public/_headers` sets sensible caching for the
hashed assets and the data file.

### Anywhere else

Netlify / Vercel use the same `npm run build` → `dist` settings. Or just run
`npm run build` and upload the `dist/` folder to any static host.

## Roadmap

- Optional live inventory via the [Bitjita API](https://bitjita.com/docs/api) to
  subtract what you already have.
- Optional short links (needs a tiny backend) on top of the link-encoded builds.

## License

MIT — see [LICENSE](LICENSE).
