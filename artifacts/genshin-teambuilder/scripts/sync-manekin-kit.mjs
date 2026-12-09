// Fetches Manekin / Manekina's talent kit from Project Amber
// (https://gi.yatta.moe) and writes it to src/data/manekin-kit.json in
// genshin-db's talent shape ({ name, description, attributes: { labels,
// parameters } }), so the rest of the app treats them like any character.
//
// genshin-db (5.2.15) and Genshin Optimizer don't include their kit. The JSON
// is committed; precompute-data.mjs reads it, so builds never hit the network.
//
// Run:  pnpm --filter @workspace/genshin-teambuilder run sync:manekin
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = resolve(__dirname, "..", "src", "data", "manekin-kit.json");
const API = "https://gi.yatta.moe/api/v2/en/avatar";
const IDS = { Manekin: 10000117, Manekina: 10000118 };

const fetchAvatar = async (id) => {
  const res = await fetch(`${API}/${id}`, { headers: { "user-agent": "genshin-teambuilder-sync" } });
  if (!res.ok) throw new Error(`${API}/${id}: HTTP ${res.status}`);
  return (await res.json()).data;
};

// Amber escapes newlines as a literal backslash-n and keeps in-game color tags.
const unescape = (s) => String(s ?? "").replace(/\\n/g, "\n");
const plain = (s) => unescape(s).replace(/<[^>]+>/g, "").trim();

// Amber talent `type`: 0 = Normal Attack / Elemental Skill (in that order),
// 1 = Elemental Burst, 2 = passives (in order).
const toKit = (avatar) => {
  const entries = Object.entries(avatar.talent ?? {}).sort((a, b) => Number(a[0]) - Number(b[0]));
  const active = entries.filter(([, t]) => t.type === 0).map(([, t]) => t);
  const burst = entries.filter(([, t]) => t.type === 1).map(([, t]) => t);
  const passives = entries.filter(([, t]) => t.type === 2).map(([, t]) => t);
  if (active.length < 2 || burst.length < 1) throw new Error(`Unexpected talent layout for ${avatar.name}`);

  const combat = (t) => {
    const levels = Object.keys(t.promote ?? {})
      .map(Number)
      .sort((a, b) => a - b);
    const labels = (t.promote?.[levels[0]]?.description ?? []).filter(Boolean);
    const used = new Set([...labels.join(" ").matchAll(/\{param(\d+):/g)].map((m) => Number(m[1])));
    const parameters = {};
    for (const n of [...used].sort((a, b) => a - b))
      parameters[`param${n}`] = levels.map((lv) => t.promote[lv].params[n - 1]);
    return {
      name: t.name,
      descriptionRaw: unescape(t.description),
      description: plain(t.description),
      attributes: { labels, parameters },
    };
  };
  const passive = (t) => ({ name: t.name, descriptionRaw: unescape(t.description), description: plain(t.description) });

  const kit = { combat1: combat(active[0]), combat2: combat(active[1]), combat3: combat(burst[0]) };
  passives.slice(0, 3).forEach((t, i) => (kit[`passive${i + 1}`] = passive(t)));
  return kit;
};

const kits = {};
for (const [name, id] of Object.entries(IDS)) kits[name] = toKit(await fetchAvatar(id));

if (JSON.stringify(kits.Manekin) !== JSON.stringify(kits.Manekina))
  console.warn("warn: Manekin and Manekina kits differ; both are stored separately.");

writeFileSync(
  OUT_PATH,
  JSON.stringify({ source: { api: API, ids: IDS, fetchedAt: new Date().toISOString() }, talents: kits }, null, 1) + "\n",
);
for (const [k, t] of Object.entries(kits.Manekin))
  console.log(`${k}: ${t.name}${t.attributes ? ` (${t.attributes.labels.length} rows)` : ""}`);
console.log(`Wrote ${OUT_PATH}`);
