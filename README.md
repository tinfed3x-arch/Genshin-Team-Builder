# Genshin Impact Team Builder

A static, install-as-PWA web app for planning Genshin Impact teams: pick four
characters, set their constellations, weapons, artifact sets, mainstats, and
talent priorities, and share the resulting team via a compact URL.

Live site: <https://tinfed3x-arch.github.io/Genshin-Team-Builder/>

## Features

- Three tools under one navigation bar: Team Builder, Synergy Finder and
  Inventory. An empty Team Builder introduces all three.
- Team check: Elemental Resonances, Moonsign / Hexerei, and which Lunar or
  Stellar reactions the team can trigger (or which enabler it's missing).
  Each filled slot links to the Synergy Finder for that character.
- The Synergy Finder works on the same team: add a teammate to a slot, or
  equip a weapon or artifact set on a team member, straight from the results.
  The team is kept between pages and visits.
- Four character slots with element, weapon, rarity, ascension stat, talents,
  and constellation details.
- Valid artifact mainstats per slot (sands / goblet / circlet).
- 4-piece or 2 × 2-piece set bonus configuration with the right bonus text
  shown for each mode.
- Weapon picker filtered by the selected character's weapon type.
- Save teams locally and share them via a short URL (about 60 characters for
  a full team; older long #team= links still open). "More" has a farming
  list export (CSV: each character's weapon, artifact sets and main stats).
- Direct link out to the matching [KeqingMains](https://keqingmains.com/)
  community guide for each character.
- Synergy Finder (`/synergy`): pick a character and one of their hits; it
  reads what the hit scales on (ATK / HP / DEF / EM, attack type, element)
  and lists the teammates, weapons, artifact sets, Elemental Resonances and
  Moonsign bonus whose party buffs help it, grouped by damage-formula pool:
  bonuses in a pool add together and the pools multiply (Base DMG: scaling
  stat and flat DMG; DMG Bonus%: elemental, talent and universal; CRIT;
  enemy DEF; enemy RES; amplifying reaction; Reaction DMG for reaction
  targets), plus energy and utility. The target's own kit is listed first in
  each pool ("Own kit"), so you can see what is already there. Reaction side
  effects from Genshin Optimizer's Reaction sheet are listed as team bonuses:
  Superconduct's Physical RES shred and Stellar-Conduct's Polestar Field.
  Lunar and Stellar reactions are character-locked: they only happen with an
  enabler in the party, whose passive converts the ordinary reaction. The
  sync reads these from the game text ("...it will be converted into the
  Lunar-Charged reaction", "...it will be changed to Stellar-Conduct") into `reactionEnablers` in go-data.json, and the
  finder notes them on those targets. Currently:
  - Lunar-Charged (from Electro-Charged): Columbina, Flins, Ineffa
  - Lunar-Bloom (from Bloom): Columbina, Lauma, Nefer
  - Lunar-Crystallize (from Hydro Crystallize): Columbina, Linnea, Zibai
  - Stellar-Conduct (from Superconduct): Mitya, Odette, Sandrone, Traveler (Cryo)
  - Stellar Swirl (from Cryo Swirl): Odette, Sandrone, Traveler (Cryo), Vesna
  Other characters' "Radiance" states (Beidou, Yae Miko, Diona...) only
  activate inside a Polestar Field or after a Stellar Swirl; they don't
  create one.
  Energy and utility buffs are filtered by kind from an expandable
  checklist (Energy, ATK SPD, infusion, CD reduction, heals, healing
  bonuses, shields, interruption resistance, grouping, taunt, DMG
  reduction & RES, stamina, Move SPD). Heals and shields come from GO's heal
  and shield formulas; interruption resistance, grouping ("pulls in nearby
  opponents", checked against the wiki's Vacuum Field list) and taunts come
  from the game text.
  Buffs that only reach some teammates (an element, weapon type, Hexerei
  or Moonsign characters, per Genshin Optimizer) are hidden when the target
  does not qualify. Buffs with a bigger Hexerei-only version (Albedo's and
  Sucrose's Witch passives, Sucrose C6, Angelos Heptades) are marked
  "Stronger for Hexerei" when the target is Hexerei. Hits that deal Lunar
  or Stellar reaction DMG (Zibai's Spirit Steed's Stride 2nd hit, Flins'
  Lunar-Charged burst phases) are marked and only list what Genshin
  Optimizer's reaction formula uses (the reaction's own bonuses, CRIT, EM,
  RES shred), and Swirl bonuses limited to one element say so ("Cryo
  Swirl"). Ordinary hits can apply Vaporize / Melt / Aggravate / Spread
  (a "Reaction" picker), and the reactions a character triggers (Swirl per
  element, Overloaded, Bloom, Hyperbloom, Lunar reactions...) are listed as
  their own hits, each with only the buffs that reaction's damage uses.
  Weapons and artifact sets also list what they give their own holder
  ("wielder only" / "wearer only"; weapons only for the target's weapon
  type), and a collapsible Food card lists the stat-boosting dishes
  (from genshin-db) that help the hit. A few party effects Genshin Optimizer doesn't model
  (flat Energy restores such as Raiden's burst or Scholar, Raiden C6's
  Burst CD cut, Wriothesley C4's ATK SPD, Kachina C4's DEF) are added by
  hand from the game text in `scripts/sync-go-data.mjs`.
  Group results by formula pool (characters, weapons, artifact sets, food
  and team bonuses, each switchable, with food dishes placed in the pools
  their stats belong to) or by teammate (characters only) (one card per character with
  everything they give the hit, broadest first).
  Filters for teammate constellations and your inventory. Kits that infuse
  their own attacks (Arlecchino, Yoimiya, Navia...) default to their element.
- Inventory profiles: keep separate owned characters / weapons /
  constellations / refinements per account and switch between them.
- Screenshot scan (Inventory → Scan screenshots): upload screenshots of the
  game's Characters screen (sorted by Constellation Unlock Level) and/or the
  Inventory weapon grid, and the app reads which characters and weapons you
  own, with constellations and refinements. It matches each card against the
  icon art (enka.network), including outfits and weapons' ascended art, and reads the
  badge in its corner, all in the browser. Review and correct the results,
  then import them or download a GOOD file. The review shows what each
  entry changes against your inventory; nothing is removed, refinements are
  never lowered, and an unsure constellation reading never replaces a saved
  one. The Traveler is read per element (from the card's element icon), and
  1–2★ weapons are skipped. Levels, talents and artifacts aren't read.
- Installable as a PWA, works offline after first load.
- Game data updates automatically: a precomputed snapshot ships with each
  build, and the app falls back to that snapshot when no API is reachable
  (so the static GitHub Pages deploy works fully offline).

## Credits & data sources

- Character, weapon, and artifact data: the
  [`genshin-db`](https://www.npmjs.com/package/genshin-db) npm package.
- Party-buff metadata (Synergy Finder) and Witch's Eve Rite / Witch's
  Revelation passive text:
  [Genshin Optimizer](https://github.com/frzyc/genshin-optimizer) (MIT),
  extracted into `src/data/go-data.json` by `scripts/sync-go-data.mjs`.
- Manekin / Manekina talents (not in genshin-db or Genshin Optimizer):
  [Project Amber](https://gi.yatta.moe/), saved to
  `src/data/manekin-kit.json` by `scripts/sync-manekin-kit.mjs`
  (`pnpm --filter @workspace/genshin-teambuilder run sync:manekin`). Their
  element follows the Traveler's in game, so a team slot lets you pick it,
  and a Traveler in the same team overrides it.
- Character icons: the [Enka.Network](https://enka.network/) static asset CDN.
- Build / playstyle reference links: the
  [KeqingMains](https://keqingmains.com/) community wiki.
- Genshin Impact and all related assets are © COGNOSPHERE PTE. LTD. /
  HoYoverse. This project is a fan-made build planner with no official
  affiliation.

## Tech stack

- React + Vite, TypeScript, Tailwind CSS, shadcn/ui, Radix Collapsible.
- Workspace managed with pnpm; deployed to GitHub Pages via the workflow at
  `.github/workflows/deploy-gh-pages.yml`.

## Local development

```bash
pnpm install
pnpm --filter @workspace/genshin-teambuilder run dev
```

### Refreshing Genshin Optimizer data

`src/data/go-data.json` is committed, so normal builds never touch Genshin
Optimizer. To refresh it (e.g. after a game patch), run:

```bash
pnpm --filter @workspace/genshin-teambuilder run sync:go -- --pull
```

This keeps a shallow, sparse GO checkout in
`artifacts/genshin-teambuilder/.cache/` (gitignored), re-extracts every
`teamBuff` block plus the `lockedPassive` text, and prints warnings for
characters genshin-db has that GO doesn't yet. Review the diff of
`go-data.json` before committing.

### Automatic weekly refresh

`.github/workflows/refresh-data.yml` runs every Monday (and on demand from
the Actions tab). It updates genshin-db within its version range, re-runs
`sync:go -- --pull` and `sync:manekin`, typechecks and builds, and if any
data changed opens a pull request from the `data-refresh` branch. Merging it
deploys. Opening the PR requires Settings → Actions → General → "Allow
GitHub Actions to create and approve pull requests"; without it the
changes are still pushed to `data-refresh`.

## Deploying

The site is fully static. To build a deployable bundle for any sub-path:

```bash
BASE_PATH=/<sub-path>/ pnpm --filter @workspace/genshin-teambuilder run build:gh-pages
```

The output lands in `artifacts/genshin-teambuilder/dist/public/` and includes
a `404.html` SPA fallback and a `.nojekyll` marker. For GitHub Pages, the
bundled workflow handles `BASE_PATH` automatically from the repo name — just
enable Pages with "Source: GitHub Actions" in the repo settings and push to
`main`.

## License

[MIT](./LICENSE)
