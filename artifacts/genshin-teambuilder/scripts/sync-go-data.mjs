// Extracts party-buff metadata and Witch passives from Genshin Optimizer
// (https://github.com/frzyc/genshin-optimizer, MIT) into
// src/data/go-data.json, which is committed so normal builds never need GO.
//
// Run:  pnpm --filter @workspace/genshin-teambuilder run sync:go [-- --pull]
//
// GO is checked out (sparse, shallow) into .cache/genshin-optimizer. Pass
// --pull to fetch GO's latest master before extracting.
//
// What it reads:
//   - libs/gi/sheets/src/{Characters,Weapons,Artifacts}: every `teamBuff`
//     block. We statically parse the TSX with the TypeScript compiler and
//     record WHICH stat each source buffs for the party and what gates it
//     (constellation, ascension, set pieces). Values are not evaluated: they
//     live in GO's formula engine, so the UI shows the source text instead.
//   - libs/gi/dm-localization/assets/locales/en: names and the
//     `lockedPassive` text used for Witch's Eve Rite / Witch's Revelation.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_DIR = resolve(__dirname, "..");
const GO_DIR = join(APP_DIR, ".cache", "genshin-optimizer");
const OUT_PATH = join(APP_DIR, "src", "data", "go-data.json");
const GENSHIN_DATA = join(APP_DIR, "src", "data", "genshin-data.json");
const GO_REPO = "https://github.com/frzyc/genshin-optimizer";
const SPARSE = ["libs/gi/sheets/src", "libs/gi/dm-localization/assets/locales/en"];

const git = (...args) =>
  execFileSync("git", ["-C", GO_DIR, ...args], { encoding: "utf8" }).trim();

if (!existsSync(join(GO_DIR, ".git"))) {
  console.log(`Cloning ${GO_REPO} (sparse) into ${GO_DIR} ...`);
  execFileSync(
    "git",
    ["clone", "-q", "--depth", "1", "--filter=blob:none", "--sparse", GO_REPO, GO_DIR],
    { stdio: "inherit" },
  );
  git("sparse-checkout", "set", ...SPARSE);
} else if (process.argv.includes("--pull")) {
  console.log("Updating Genshin Optimizer checkout ...");
  git("fetch", "-q", "--depth", "1", "origin", "HEAD");
  git("reset", "-q", "--hard", "FETCH_HEAD");
}
const goCommit = git("rev-parse", "HEAD");
const goCommitDate = git("log", "-1", "--format=%cI");

const SHEETS = join(GO_DIR, "libs/gi/sheets/src");
const LOCALE = join(GO_DIR, "libs/gi/dm-localization/assets/locales/en");
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

const charNames = readJson(join(LOCALE, "charNames_gen.json"));
// GO keys whose locale file has no name (typos in GO's keys).
const NAME_ALIASES = { StaresealedEdict: "Starsealed Edict" };
const weaponNames = { ...NAME_ALIASES, ...readJson(join(LOCALE, "weaponNames_gen.json")) };
const artifactNames = readJson(join(LOCALE, "artifactNames_gen.json"));
const genshinData = readJson(GENSHIN_DATA);

const ELEMENTS = ["pyro", "hydro", "electro", "cryo", "anemo", "geo", "dendro"];
// Lists GO builds stat keys from (`${key}_critDMG_` over a list). Reaction
// lists come first: a stat built from allLunarReactionKeys is Lunar reaction
// CRIT DMG (lunarcharged_critDMG_), not CRIT DMG for every element.
const ELEMENT_LISTS = [
  [/\ballLunarReactionKeys\b/, ["lunarcharged", "lunarbloom", "lunarcrystallize"]],
  [/\ballStellarReactionKeys\b/, ["stellarconduct", "stellarswirl"]],
  [/\bnonElectroEle\b/, ["pyro", "hydro", "cryo", "anemo", "geo", "dendro"]],
  [/\bbuffableEle\b/, ["pyro", "hydro", "cryo", "electro"]],
  [/\babsorbableEle\b/, ["pyro", "hydro", "electro", "cryo"]],
  [/\ballElementWithPhyKeys\b/, [...ELEMENTS, "physical"]],
  [/\ballElementKeys\b/, ELEMENTS],
];

const warnings = [];

// ---------------------------------------------------------------------------
// TSX helpers
// ---------------------------------------------------------------------------

const parse = (file) =>
  ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

const walk = (node, fn) => {
  fn(node);
  ts.forEachChild(node, (c) => walk(c, fn));
};

// name -> initializer for every `const x = ...` in the file (incl. nested
// scopes, which is how the Traveler sheets are written) plus destructured
// array bindings like `const [condPath, cond] = cond(...)`.
const collectDecls = (sf) => {
  const decls = new Map();
  walk(sf, (n) => {
    if (!ts.isVariableDeclaration(n) || !n.initializer) return;
    if (ts.isIdentifier(n.name)) {
      if (!decls.has(n.name.text)) decls.set(n.name.text, n.initializer);
    } else if (ts.isArrayBindingPattern(n.name)) {
      for (const el of n.name.elements)
        if (ts.isBindingElement(el) && ts.isIdentifier(el.name) && !decls.has(el.name.text))
          decls.set(el.name.text, n.initializer);
    }
  });
  return decls;
};

const calleeName = (call) => {
  const e = call.expression;
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  return "";
};

const numberOf = (node, decls) => {
  if (!node) return null;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (ts.isIdentifier(node) && decls.has(node.text)) return numberOf(decls.get(node.text), decls);
  return null;
};

// Order gates from "available earliest" to latest: ascension, then
// constellation, lowest first.
const gateRank = (g) => (g.asc ? g.asc : g.c ? 10 + g.c : g.set ? 20 + g.set : 99);
const strongest = (a, b) => (!a ? b : !b ? a : gateRank(a) >= gateRank(b) ? a : b);
const weakest = (gates) =>
  gates.length && gates.every(Boolean) ? [...gates].sort((a, b) => gateRank(a) - gateRank(b))[0] : null;

// Find what gates a buff node: { c: N } constellation, { asc: N } ascension,
// { set: N } artifact pieces. Only follows the node's "spine" (the value a
// conditional passes through, the factors of a product), so a C1 term that
// merely raises a cap deep inside (e.g. Furina's max Fanfare) doesn't mark the
// whole burst buff as C1. A sum/max/lookup is gated only if every branch is.
const SPINE_FIRST = new Set(["infoMut", "percent", "constant", "frac"]);
const SPINE_VALUE = new Set(["equal", "equalStr", "unequal", "unequalStr", "compareEq", "lessThan"]);
const SPINE_ANY = new Set(["prod", "fromEntries", "map", "objMap", "objKeyMap", "objKeyValMap"]);
const gateOf = (node, decls, seen = new Set(), depth = 0) => {
  if (!node || depth > 25) return null;
  const next = (n) => gateOf(n, decls, seen, depth + 1);
  const any = (nodes) => {
    for (const n of nodes) {
      const g = next(n);
      if (g) return g;
    }
    return null;
  };
  if (ts.isIdentifier(node)) {
    if (seen.has(node.text) || !decls.has(node.text)) return null;
    seen.add(node.text);
    return next(decls.get(node.text));
  }
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return next(node.expression);
  if (ts.isElementAccessExpression(node) || ts.isPropertyAccessExpression(node)) return next(node.expression);
  if (ts.isArrowFunction(node)) return next(node.body);
  if (ts.isBlock(node)) {
    const ret = node.statements.find(ts.isReturnStatement);
    return ret ? next(ret.expression) : null;
  }
  if (ts.isArrayLiteralExpression(node)) return any(node.elements);
  if (ts.isObjectLiteralExpression(node))
    return any(node.properties.map((p) => (ts.isSpreadAssignment(p) ? p.expression : p.initializer)).filter(Boolean));
  if (!ts.isCallExpression(node)) return null;
  const name = calleeName(node);
  const args = node.arguments;
  if ((name === "greaterEq" || name === "greaterEqStr") && args.length >= 3) {
    const subject = args[0].getText();
    const n = numberOf(args[1], decls) ?? 1;
    if (/input\.constellation$/.test(subject)) return { c: n };
    if (/input\.asc$/.test(subject)) return { asc: n };
    if (/input\.artSet\./.test(subject)) return { set: n };
    return next(args[2]);
  }
  if (SPINE_FIRST.has(name)) return next(args[0]);
  // SheetUtil any(v, ...conds) = v if any cond holds (Nicole C6 DEF ignore):
  // gated by v, or by the conds if every one of them is.
  if (name === "any")
    return strongest(next(args[0]), weakest(args.slice(1).map((a) => gateOf(a, decls, new Set(seen), depth + 1))));
  // The test can hold the gate too: equalStr(c6AndCorrectWep, 1, infusion)
  // (Bennett C6). Both must pass, so the later-unlocking gate wins.
  if (SPINE_VALUE.has(name)) return strongest(gateOf(args[0], decls, new Set(seen), depth + 1), next(args[2]));
  if (SPINE_ANY.has(name))
    return any(ts.isPropertyAccessExpression(node.expression) ? [...args, node.expression.expression] : args);
  if (name === "sum" || name === "max") return weakest(args.map((a) => gateOf(a, decls, new Set(seen), depth + 1)));
  if (name === "lookup" && args[1] && ts.isObjectLiteralExpression(args[1]))
    return weakest(args[1].properties.filter(ts.isPropertyAssignment).map((p) => gateOf(p.initializer, decls, new Set(seen), depth + 1)));
  return null;
};

// Who may receive a buff. GO limits some team buffs by the receiving
// character: equal(target.charEle, 'anemo', ...), equal(target.flags.isHexerei,
// 1, ...), greaterEq(sum(equal(target.charEle, 'pyro', 1), ...), 1, ...), or
// equal(target.charKey, key, ...) (the holder only). Walks the same spine as
// gateOf and ANDs what it finds; a sum/max/lookup keeps only what every
// branch shares. Returns { elements?: string[], hexerei?, moonsign?, selfOnly? } or null.
const mergeReq = (a, b) => {
  if (!a) return b;
  if (!b) return a;
  const out = { ...a, ...b };
  if (a.elements && b.elements) out.elements = a.elements.filter((e) => b.elements.includes(e));
  if (a.weapons && b.weapons) out.weapons = a.weapons.filter((e) => b.weapons.includes(e));
  return out;
};
const sameReq = (reqs) => {
  if (!reqs.length || reqs.some((r) => !r)) return null;
  const keys = reqs.map((r) => JSON.stringify(r));
  return keys.every((k) => k === keys[0]) ? reqs[0] : null;
};
// Self-only weapon / artifact bonuses test the wearer as `input.*` rather
// than `target.*` (A Day Carved From Rising Winds: CRIT Rate only if the
// wearer is Hexerei). restrictOfSelf() reads those the same way.
let selfSubjects = false;
const targetTest = (call) => {
  const name = calleeName(call);
  if (!["equal", "equalStr"].includes(name) || call.arguments.length < 2) return null;
  let subject = call.arguments[0].getText().replace(/\s+/g, "");
  if (selfSubjects) subject = subject.replace(/^input\./, "target.");
  const value = call.arguments[1];
  if (subject === "target.charEle" && ts.isStringLiteral(value)) return { elements: [value.text] };
  if (subject === "target.flags.isHexerei") return { hexerei: true };
  if (subject === "target.flags.isMoonsign") return { moonsign: true };
  if (subject === "target.charKey" && value.getText() === "key") return { selfOnly: true };
  return null;
};
const restrictOf = (node, decls, seen = new Set(), depth = 0) => {
  if (!node || depth > 25) return null;
  const next = (n) => restrictOf(n, decls, seen, depth + 1);
  const all = (nodes) => sameReq(nodes.map((n) => restrictOf(n, decls, new Set(seen), depth + 1)));
  if (ts.isIdentifier(node)) {
    if (seen.has(node.text) || !decls.has(node.text)) return null;
    seen.add(node.text);
    return next(decls.get(node.text));
  }
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return next(node.expression);
  if (ts.isElementAccessExpression(node) || ts.isPropertyAccessExpression(node)) return next(node.expression);
  if (ts.isArrowFunction(node)) return next(node.body);
  if (ts.isBlock(node)) {
    const ret = node.statements.find(ts.isReturnStatement);
    return ret ? next(ret.expression) : null;
  }
  if (ts.isArrayLiteralExpression(node)) return all([...node.elements]);
  if (ts.isObjectLiteralExpression(node))
    return all(node.properties.map((p) => (ts.isSpreadAssignment(p) ? p.expression : p.initializer)).filter(Boolean));
  if (!ts.isCallExpression(node)) return null;
  const name = calleeName(node);
  const args = node.arguments;
  const own = targetTest(node);
  if (own) return mergeReq(own, next(args[2]));
  if (["greaterEq", "greaterEqStr", "equal"].includes(name) && args.length >= 3) {
    // greaterEq|equal(sum(equal(target.charEle, 'pyro', 1), equal(...)), 1, value)
    let subjectReq = null;
    if (ts.isCallExpression(args[0]) && calleeName(args[0]) === "sum") {
      const parts = args[0].arguments.map((a) => (ts.isCallExpression(a) ? targetTest(a) : null));
      if (parts.length && parts.every((r) => r?.elements)) subjectReq = { elements: parts.flatMap((r) => r.elements) };
    }
    return mergeReq(subjectReq, next(args[2]));
  }
  if (SPINE_FIRST.has(name) || name === "any") return next(args[0]);
  if (SPINE_VALUE.has(name)) return mergeReq(restrictOf(args[0], decls, new Set(seen), depth + 1), next(args[2]));
  if (name === "prod") return args.reduce((acc, a) => mergeReq(acc, restrictOf(a, decls, new Set(seen), depth + 1)), null);
  if (SPINE_ANY.has(name)) {
    // objKeyMap(keys, fn): the restriction sits in the function, not the keys.
    for (const n of ts.isPropertyAccessExpression(node.expression) ? [...args, node.expression.expression] : args) {
      const r = restrictOf(n, decls, new Set(seen), depth + 1);
      if (r) return r;
    }
    return null;
  }
  if (name === "sum" || name === "max") return all([...args]);
  // lookup(target.weaponType, { sword: 1, claymore: 1, polearm: 1 }, 0)
  if (name === "lookup" && args[0]?.getText() === "target.weaponType" && args[1] && ts.isObjectLiteralExpression(args[1]))
    return { weapons: args[1].properties.map((p) => propName(p)).filter(Boolean) };
  if (name === "lookup" && args[1] && ts.isObjectLiteralExpression(args[1]))
    return all(args[1].properties.filter(ts.isPropertyAssignment).map((p) => p.initializer));
  return null;
};

// A buff written as sum(a, b) (e.g. Albedo: A4 EM + C2 EM) is really two
// buffs with different sources; split it (following up to two aliases).
const splitSum = (node, decls) => {
  let n = node;
  for (let i = 0; i < 3 && ts.isIdentifier(n) && decls.has(n.text); i++) n = decls.get(n.text);
  if (ts.isCallExpression(n) && calleeName(n) === "sum" && n.arguments.length > 1) return [...n.arguments];
  return [node];
};

// Every identifier reachable from a node through local declarations.
const closureIdents = (node, decls, maxDepth = 4) => {
  const out = new Set();
  const visit = (n, d) => {
    walk(n, (x) => {
      if (!ts.isIdentifier(x) || out.has(x.text)) return;
      out.add(x.text);
      if (d < maxDepth && decls.has(x.text)) visit(decls.get(x.text), d + 1);
    });
  };
  visit(node, 0);
  return out;
};

const closureText = (node, decls) =>
  [node.getText(), ...[...closureIdents(node, decls, 3)].filter((i) => decls.has(i)).map((i) => decls.get(i).getText())].join("\n");

const STAT_KEY = /^(atk|hp|def|eleMas|[a-z][A-Za-z]*_[A-Za-z_]*)$/;

// Stat keys mentioned in an expression we can't read structurally (spreads,
// objMap(...), Object.fromEntries(...)): literal keys and `${ele}_x_` templates.
const scanKeys = (node, decls) => {
  const text = closureText(node, decls);
  const keys = new Set();
  for (const m of text.matchAll(/['"]([a-z][A-Za-z]*_[A-Za-z_]*)['"]\s*[,:\]]/g)) keys.add(m[1]);
  for (const m of text.matchAll(/`\$\{(\w+)\}(_[A-Za-z_]+)`/g)) {
    let elements = null;
    const v = decls.get(m[1]);
    // Only an element name counts: an arrow parameter can shadow the sheet's
    // own `const key = 'HakushinRing'` (objKeyValMap(nonElectroEle, (key) => ...)).
    if (v && ts.isStringLiteral(v) && [...ELEMENTS, "physical"].includes(v.text)) elements = [v.text];
    if (!elements) elements = (ELEMENT_LISTS.find(([re]) => re.test(text)) ?? [null, ELEMENTS])[1];
    for (const e of elements) keys.add(`${e}${m[2]}`);
  }
  return [...keys];
};

const propName = (p, decls) => {
  const n = p.name;
  if (!n) return null;
  if (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNumericLiteral(n)) return n.text;
  if (ts.isComputedPropertyName(n)) {
    const e = n.expression;
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  }
  return null;
};

// teamBuff: { premod: {...}, total: {...}, infusion: { team }, ... }
const SKIP_SECTIONS = new Set(["nonStacking", "tally"]);
// Reads { premod: {...}, total: {...}, infusion } into { stat, node } entries.
const readBuffSections = (obj, decls, entries, only = null) => {
    for (const section of obj.properties) {
      const sectionName = propName(section, decls);
      if (SKIP_SECTIONS.has(sectionName)) continue;
      if (only && !only.has(sectionName)) continue;
      if (sectionName === "infusion") {
        const init = ts.isPropertyAssignment(section) ? section.initializer : null;
        if (init) entries.push({ stat: "infusion", node: init });
        continue;
      }
      const init = ts.isPropertyAssignment(section)
        ? section.initializer
        : ts.isShorthandPropertyAssignment(section)
          ? section.name
          : null;
      if (!init) continue;
      if (!ts.isObjectLiteralExpression(init)) {
        for (const stat of scanKeys(init, decls)) entries.push({ stat, node: init });
        continue;
      }
      for (const p of init.properties) {
        if (ts.isSpreadAssignment(p)) {
          for (const stat of scanKeys(p.expression, decls)) entries.push({ stat, node: p.expression });
        } else if (ts.isShorthandPropertyAssignment(p)) {
          entries.push({ stat: p.name.text, node: p.name });
        } else if (ts.isPropertyAssignment(p)) {
          const stat = propName(p, decls);
          if (stat) entries.push({ stat, node: p.initializer });
          else for (const s of scanKeys(p.initializer, decls)) entries.push({ stat: s, node: p.initializer });
        }
      }
    }
};

const readTeamBuff = (sf, decls) => {
  const entries = []; // { stat, node }
  walk(sf, (n) => {
    if (!ts.isPropertyAssignment(n) || propName(n) !== "teamBuff") return;
    if (!ts.isObjectLiteralExpression(n.initializer)) return; // `teamBuff: true` in UI
    readBuffSections(n.initializer, decls, entries);
  });
  return entries.filter((e) => STAT_KEY.test(e.stat) || e.stat === "infusion");
};

// What a weapon / artifact set gives its own holder: the premod / total
// sections of the data object passed to dataObjFor{Weapon,Artifact}Sheet,
// outside teamBuff (which already reaches the holder too).
const SELF_SECTIONS = new Set(["premod", "total"]);
const readSelfBuff = (sf, decls, callee = /^dataObjFor(Weapon|Artifact)Sheet$/) => {
  const entries = [];
  const visit = (node) => {
    if (ts.isPropertyAssignment(node) && propName(node) === "teamBuff") return;
    if (ts.isObjectLiteralExpression(node) && node.properties.some((p) => SELF_SECTIONS.has(propName(p, decls))))
      readBuffSections(node, decls, entries, SELF_SECTIONS);
    ts.forEachChild(node, visit);
  };
  walk(sf, (n) => {
    if (ts.isCallExpression(n) && callee.test(calleeName(n))) n.arguments.forEach(visit);
  });
  return entries.filter((e) => STAT_KEY.test(e.stat));
};

// The talent sheet object (`const sheet: TalentSheet = { skill: ..., ... }`)
// mapped to the identifiers each section references.
const readSections = (sf, typeRe) => {
  const sections = new Map();
  walk(sf, (n) => {
    if (sections.size || !ts.isVariableDeclaration(n) || !n.type) return;
    if (!typeRe.test(n.type.getText()) || !n.initializer || !ts.isObjectLiteralExpression(n.initializer)) return;
    for (const p of n.initializer.properties) {
      const name = propName(p);
      if (!name || !ts.isPropertyAssignment(p)) continue;
      const ids = new Set();
      walk(p.initializer, (x) => ts.isIdentifier(x) && ids.add(x.text));
      sections.set(name, ids);
    }
  });
  return sections;
};

const CHAR_SECTION_ORDER = [
  "skill", "burst", "passive1", "passive2", "passive3", "lockedPassive", "auto",
  "constellation1", "constellation2", "constellation3", "constellation4", "constellation5", "constellation6",
];

// Which sheet section displays this buff? Only file-local node names count,
// and names shown in 3+ sections (dm, ct, shared helpers) are ignored.
const findSection = (node, decls, sections, order) => {
  const freq = new Map();
  for (const ids of sections.values()) for (const i of ids) freq.set(i, (freq.get(i) ?? 0) + 1);
  const useful = (i) => decls.has(i) && (freq.get(i) ?? 0) < 3;
  const direct = new Set();
  walk(node, (x) => ts.isIdentifier(x) && direct.add(x.text));
  for (const pool of [direct, closureIdents(node, decls, 3)])
    for (const s of order) {
      const ids = sections.get(s);
      if (ids && [...pool].some((i) => useful(i) && ids.has(i))) return s;
    }
  return null;
};

// ---------------------------------------------------------------------------
// Extract
// ---------------------------------------------------------------------------

const buffs = [];
const seenBuff = new Map();
// Receiver limits the game text states but GO's sheet doesn't encode (or
// encodes in a way restrictOf can't read). Found by checking the in-game text
// with a local model; each was confirmed against the text by hand.
const REQUIRES_OVERRIDES = {
  // A1: "Sword, Claymore, or Polearm-wielding characters within the field".
  // GO checks the weapon only for the infusion, not the ATK SPD.
  "Chongyun|passive1|atkSPD_": { weapons: ["sword", "claymore", "polearm"] },
  // A4: the active character gains EM only if they're Moonsign. GO tests
  // active.flags.isMoonsign, which is the receiver here.
  "Linnea|passive2|eleMas": { moonsign: true },
  // Wearer-only bonuses that switch on after the WEARER triggers a reaction,
  // so only elements that can trigger it ever get them. GO leaves these to a
  // manual toggle. Found by scanning weapon / artifact text for "after
  // triggering <reaction>"; bonuses any party member can trigger, or that
  // other actions also grant, are left alone.
  // 4pc: "CRIT Rate by 16% ... after they trigger a Stellar Swirl reaction".
  "Scarlet Proof|set4|critRate_": { elements: ["anemo"] },
  // "For 12s after triggering a Swirl or Stellar Swirl reaction, ATK increases by 24%".
  "Astral Vulture's Crimson Plumage|weapon|atk_": { elements: ["anemo"] },
  // "after triggering a Lunar-Charged reaction ... CRIT DMG is increased by 28%".
  "Bloodsoaked Ruins|weapon|critDMG_": { elements: ["hydro", "electro"] },
  // "After the equipping character triggers Burning ... the DMG dealt is increased by 18%".
  "Lumidouce Elegy|weapon|all_dmg_": { elements: ["pyro", "dendro"] },
  // Same idea for other wearer conditions found in the text:
  // 2pc "While ... in Nightsoul's Blessing", 4pc "After ... consumes 1 Nightsoul point".
  "Obsidian Codex|set2|all_dmg_": { nightsoul: true },
  "Obsidian Codex|set4|critRate_": { nightsoul: true },
  // "Upon causing an Overloaded, Superconduct, ... or Electro-infused Swirl reaction":
  // every element can take part except Geo.
  "Dark Iron Sword|weapon|atk_": { elements: ["pyro", "hydro", "electro", "cryo", "anemo", "dendro"] },
  // "Upon causing a Vaporize, Electro-Charged, Frozen, Bloom, ... or a Hydro-infused Swirl reaction".
  "Emerald Orb|weapon|atk_": { elements: ["pyro", "hydro", "electro", "cryo", "anemo", "dendro"] },
  // "Dealing Cryo DMG to opponents increases ... Normal and Charged Attack DMG";
  // "when Aloy equips Predator, ATK is increased by 66".
  "Predator|weapon|normal_dmg_": { elements: ["cryo"] },
  "Predator|weapon|charged_dmg_": { elements: ["cryo"] },
  "Predator|weapon|atk": { characters: ["Aloy"] },
  // "When the equipping character deals Lunar-Bloom DMG ... CRIT DMG is increased by 24%".
  "Reliquary of Truth|weapon|critDMG_": { elements: ["hydro", "dendro"] },
};

// Hexerei: Secret Rite (2+ Hexerei characters in the party), which GO writes
// as greaterEq(tally.hexerei, 2, ...). "required" when the whole bonus needs
// it (Gest of the Mighty Wolf's CRIT DMG), "bonus" when it only makes the
// bonus bigger (Disaster and Remorse's +75%).
const riteOf = (node, decls) => {
  if (!/tally\.hexerei/.test(closureText(node, decls))) return {};
  // Required when the value is only reachable through the tally check,
  // however many other conditions wrap it (Fischl: active character →
  // not Fischl → tally). sum / prod around it means it only adds on top.
  const required = (n, depth = 0) => {
    if (!n || depth > 20) return false;
    if (ts.isIdentifier(n)) return decls.has(n.text) ? required(decls.get(n.text), depth + 1) : false;
    if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n)) return required(n.expression, depth + 1);
    // `{ ...node }` is a plain copy (Fischl's self version).
    if (ts.isObjectLiteralExpression(n) && n.properties.length === 1 && ts.isSpreadAssignment(n.properties[0]))
      return required(n.properties[0].expression, depth + 1);
    if (!ts.isCallExpression(n)) return false;
    const name = calleeName(n);
    const args = n.arguments;
    if (name === "greaterEq" && args[0]?.getText().replace(/\s+/g, "") === "tally.hexerei") return true;
    if (["equal", "unequal", "greaterEq", "lessThan", "equalStr", "greaterEqStr"].includes(name) && args.length >= 3)
      return required(args[2], depth + 1);
    if (name === "infoMut") return required(args[0], depth + 1);
    return false;
  };
  return { secretRite: required(node) ? "required" : "bonus" };
};

// A buff everyone gets, with a bigger Hexerei-only branch (Albedo's and
// Sucrose's Witch passives: Solar vs Silver / Small vs Large Wind Spirit;
// Sucrose C6). restrictOf drops a limit only some branches carry, so mark it.
/** Wearer limits on a self-only weapon / artifact bonus. */
const selfReqOf = (node, decls) => {
  selfSubjects = true;
  try {
    const requires = restrictOf(node, decls);
    // "Only the holder" is implied for a self bonus.
    if (requires) delete requires.selfOnly;
    return requires && Object.keys(requires).length ? { requires } : {};
  } finally {
    selfSubjects = false;
  }
};

const reqOf = (node, decls) => {
  const requires = restrictOf(node, decls);
  const out = { requires };
  if (!requires?.hexerei && /target\.flags\.isHexerei/.test(closureText(node, decls))) out.hexereiBonus = true;
  return out;
};
// Same, where GO doesn't encode the Hexerei branch: Sucrose's Witch passive
// (Large Wind Spirit: "nearby Hexerei party members" get the bigger bonus).
const HEXEREI_BONUS_OVERRIDES = new Set(["Sucrose|lockedPassive"]);

// Swirl bonuses that only boost one swirled element; GO writes them as plain
// swirl_dmg_. The app names the element in the label.
const SWIRL_ELEMENT = {
  // Revelation: "Cryo Swirl and Stellar Swirl reaction DMG dealt is increased by 50%".
  "Qiqi|lockedPassive|swirl_dmg_": "cryo",
  // C6 (Radiance: Stellar Swirl): "Cryo Swirl, Stellar Swirl reaction DMG increased by 40%".
  "Diona|constellation6|swirl_dmg_": "cryo",
  // C1: "Hydro Swirl DMG increases by 15%".
  "Mona|constellation1|swirl_dmg_": "hydro",
};

// Party buffs tied to who is on-field (kit text says "active character",
// which means the on-field one, or the source has to stay on-field):
//   off   - only a teammate's off-field hits get it, because the source must
//           be on-field (Lohen's A4 needs Masterstroke, which ends when he
//           swaps off). Left out for Normal / Charged / Plunging hits.
//   on    - only the on-field character gets it, for as long as they're out.
//   grant - handed to whoever is on-field when it triggers, for a set time.
// Keyed source|talent; the source's own self buffs are never marked.
const FIELD_RULES = {
  "Lohen|passive2": "off",
  "Kaveh|burst": "off",
  "Yumemizuki Mizuki|skill": "off",
  "Sigewinne|passive1": "off",
  "Aino|constellation6": "on",
  "Albedo|constellation4": "on",
  "Albedo|constellation6": "on",
  "Barbara|constellation2": "on",
  "Candace|burst": "on",
  "Chevreuse|constellation1": "on",
  "Citlali|constellation1": "on",
  "Columbina|constellation2": "on",
  "Dahlia|passive2": "on",
  "Dahlia|constellation6": "on",
  "Durin|constellation1": "on",
  "Escoffier|constellation2": "on",
  "Ganyu|passive2": "on",
  "Gorou|skill": "on",
  "Iansan|burst": "on",
  "Iansan|constellation2": "on",
  "Iansan|passive2": "on",
  "Illuga|burst": "on",
  "Illuga|constellation4": "on",
  "Ineffa|passive2": "on",
  "Kachina|constellation4": "on",
  "Linnea|passive2": "on",
  "Mavuika|passive2": "on",
  "Mika|constellation6": "on",
  "Mitya|constellation1": "on",
  "Nahida|passive1": "on",
  "Shenhe|passive1": "on",
  "Shenhe|constellation2": "on",
  "Traveler (Dendro)|passive1": "on",
  "Traveler (Pyro)|constellation1": "on",
  "Vodyanitsa|constellation2": "on",
  "Xianyun|passive2": "on",
  "Yelan|passive2": "on",
  "Yaoyao|constellation6": "on",
  "Xingqiu|passive1": "on",
  "Aino|constellation1": "grant",
  "Iansan|constellation6": "grant",
  "Kujou Sara|skill": "grant",
  "Linnea|constellation4": "grant",
  "Ororon|constellation6": "grant",
  "Prune|constellation6": "grant",
  "Traveler (Cryo)|constellation2": "grant",
  "Yaoyao|constellation1": "grant",
};

const pushBuff = (b) => {
  const field = b.sourceType === "character" && !b.self && FIELD_RULES[`${b.source}|${b.talent}`];
  if (field) b.field = field;
  const swirlEl = SWIRL_ELEMENT[[b.source, b.talent, b.stat].join("|")];
  if (swirlEl) b.variant = swirlEl;
  if (HEXEREI_BONUS_OVERRIDES.has(`${b.source}|${b.talent}`)) b.hexereiBonus = true;
  if (!b.hexereiBonus) delete b.hexereiBonus;
  if (b.requires?.selfOnly) return; // holder only: not a party buff
  const override = REQUIRES_OVERRIDES[[b.source, b.talent, b.stat].join("|")];
  if (override) b.requires = { ...b.requires, ...override };
  if (!b.requires || !Object.keys(b.requires).length || b.requires.elements?.length === 0 || b.requires.weapons?.length === 0)
    delete b.requires;
  if (!b.self) delete b.self;
  if (!b.secretRite) delete b.secretRite;
  const id = [b.sourceType, b.source, b.talent, b.stat, b.self ? "self" : ""].join("|");
  const existing = seenBuff.get(id);
  if (existing) {
    // Same stat from two branches: keep the looser restriction.
    if (JSON.stringify(existing.requires) !== JSON.stringify(b.requires)) {
      // One branch Hexerei-only, the other open to all (Angelos Heptades).
      if (existing.requires?.hexerei || b.requires?.hexerei) existing.hexereiBonus = true;
      delete existing.requires;
    }
    if (b.hexereiBonus) existing.hexereiBonus = true;
    if (!b.notSelf) delete existing.notSelf;
    // One branch needs Secret Rite, another doesn't: it only makes it stronger.
    if (existing.secretRite !== b.secretRite) existing.secretRite = "bonus";
    return;
  }
  seenBuff.set(id, b);
  buffs.push(b);
};

// ---------------------------------------------------------------------------
// Self infusion: which of a character's own Normal / Charged / Plunging
// Attacks their kit can turn elemental (Yoimiya's skill, Arlecchino, Mavuika's
// Flamestrider...). GO writes these either as `infusion: { overridableSelf |
// nonOverridableSelf }` or per hit, as dmgNode(..., 'normal', { hit: { ele } }).
// Constellation-gated ones are skipped so C0 defaults stay right.
// ---------------------------------------------------------------------------

const AUTO_MOVES = { normal: "normal", charged: "charged", plunging_collision: "plunging", plunging_impact: "plunging" };
const DMG_FNS = new Set(["dmgNode", "customDmgNode", "plungingDmgNodes", "splitScaleDmgNode"]);
// ---------------------------------------------------------------------------
// Reaction hits: talent rows that deal Lunar / Stellar reaction DMG instead of
// ordinary DMG (lunarDmgNode / stellarDmgNode / stellarTalentDmgNode, e.g.
// Zibai's Spirit Steed's Stride 2nd hit). GO's damage formula for those uses
// the reaction's own bonuses, not Elemental / talent DMG%.
// GO's dm values index skillParam_gen.<auto|skill|burst>[n], which is the
// game's {param n+1} that genshin-db's talent rows reference, so the result
// is keyed combat1/2/3 -> param number.
// ---------------------------------------------------------------------------

const REACTION_NODES = new Set(["lunarDmgNode", "stellarDmgNode", "stellarTalentDmgNode"]);
const REACTION_KEYS = new Set(["lunarcharged", "lunarbloom", "lunarcrystallize", "stellarconduct", "stellarswirl"]);
const LUNAR_ELEMENT = { lunarcharged: "electro", lunarbloom: "dendro", lunarcrystallize: "geo" };
const TALENT_COMBAT = { auto: "combat1", skill: "combat2", burst: "combat3" };

// Replays the counters in `const dm = { skill: { a: skillParam_gen.skill[++s] } }`
// to find which skillParam_gen index each dm path reads.
const dmParamIndex = (sf, decls) => {
  let dm = decls.get("dm");
  while (dm && (ts.isAsExpression(dm) || ts.isSatisfiesExpression?.(dm) || ts.isParenthesizedExpression(dm))) dm = dm.expression; // `{...} as const`
  if (!dm || !ts.isObjectLiteralExpression(dm)) return null;
  const env = {};
  walk(sf, (n) => {
    if (!ts.isVariableDeclaration(n) || !ts.isIdentifier(n.name) || !n.initializer || n.pos > dm.pos) return;
    const t = n.initializer.getText();
    if (/^-?\d+$/.test(t)) env[n.name.text] = Number(t);
  });
  const evalIndex = (e) => {
    if (ts.isParenthesizedExpression(e)) return evalIndex(e.expression);
    if (ts.isNumericLiteral(e)) return Number(e.text);
    if (ts.isIdentifier(e)) return env[e.text];
    if (ts.isPrefixUnaryExpression(e) && ts.isIdentifier(e.operand) && e.operator === ts.SyntaxKind.PlusPlusToken)
      return (env[e.operand.text] += 1);
    if (ts.isPostfixUnaryExpression(e) && ts.isIdentifier(e.operand) && e.operator === ts.SyntaxKind.PlusPlusToken)
      return env[e.operand.text]++;
    if (ts.isBinaryExpression(e) && ts.isIdentifier(e.left) && e.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken)
      return (env[e.left.text] += Number(e.right.getText()));
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) return evalIndex(e.left) + evalIndex(e.right);
    return NaN;
  };
  const out = new Map(); // "skill.stride2Dmg" -> { talent: "skill", index: 1 }
  const visit = (node, path) => {
    if (ts.isElementAccessExpression(node) && /^skillParam_gen\.(auto|skill|burst|passive\d?|constellation\d|lockedPassive)$/.test(node.expression.getText())) {
      const talent = node.expression.name.text;
      const index = evalIndex(node.argumentExpression);
      if (path.length && !out.has(path.join("."))) out.set(path.join("."), { talent, index });
      return;
    }
    if (ts.isPropertyAssignment(node)) return visit(node.initializer, [...path, propName(node)]);
    // hitArr entries aren't addressable as dm.normal.hitArr; mark them with
    // their position so a dm.normal.hitArr reference never matches the first
    // entry, and hitArr.map((arr, i) => ...) can find entry i.
    if (ts.isArrayLiteralExpression(node)) return node.elements.forEach((c, i) => visit(c, [...path, `[${i}]`]));
    ts.forEachChild(node, (c) => visit(c, path));
  };
  visit(dm, []);
  return out;
};

const readReactionHits = (sf, decls) => {
  let params = null;
  const out = {};
  // Rows GO also computes as ordinary DMG: the reaction version is a Witch's
  // Revelation alternate (Wriothesley, Traveler (Cryo) Charged Attack), so the
  // row stays an ordinary hit.
  const ordinary = new Set();
  walk(sf, (n) => {
    if (ts.isCallExpression(n) && DMG_FNS.has(calleeName(n)))
      for (const m of n.getText().matchAll(/\bdm\.(\w+)\.(\w+)/g)) ordinary.add(`${m[1]}.${m[2]}`);
  });
  walk(sf, (n) => {
    if (!ts.isCallExpression(n) || !REACTION_NODES.has(calleeName(n))) return;
    const strings = n.arguments.filter(ts.isStringLiteral).map((s) => s.text);
    const reaction = strings.find((s) => REACTION_KEYS.has(s));
    if (!reaction) return;
    const element = LUNAR_ELEMENT[reaction] ?? strings[strings.indexOf(reaction) + 1];
    const ref = n.getText().match(/\bdm\.(\w+)\.(\w+)/);
    if (!ref || ordinary.has(`${ref[1]}.${ref[2]}`)) return;
    params ??= dmParamIndex(sf, decls);
    const p = params?.get(`${ref[1]}.${ref[2]}`);
    const combat = p && TALENT_COMBAT[p.talent];
    if (!combat || !Number.isInteger(p.index)) return;
    (out[combat] ??= {})[p.index + 1] = { reaction, element };
  });
  return Object.keys(out).length ? out : null;
};

// ---------------------------------------------------------------------------
// Hit types: the attack type GO gives each damage row (the move argument of
// dmgNode / customDmgNode / splitScaleDmgNode; plungingDmgNodes is Plunging).
// genshin-db lists a row under the talent it comes from, so Clorinde's Swift
// Hunt (Skill) or Sethos' Dusk Bolts (Burst) would otherwise count as Skill /
// Burst DMG; GO says Normal / Charged Attack DMG. Keyed combat1/2/3 -> param
// number like reactionHits, and only rows whose type differs from their
// talent's (Skill rows that aren't Skill DMG, and so on).
// ---------------------------------------------------------------------------

const GO_MOVES = { ...AUTO_MOVES, skill: "skill", burst: "burst" };
const MOVE_ARG = { dmgNode: 2, splitScaleDmgNode: 2, customDmgNode: 1 };
const COMBAT_TYPE = { combat2: "skill", combat3: "burst" };

const readHitTypes = (sf, decls) => {
  const params = dmParamIndex(sf, decls);
  if (!params) return null;
  const out = {};
  const record = (key, move) => {
    // A group (dm.skill.plunging, a hitArr row): every param under it.
    const found = params.has(key) ? [params.get(key)] : [...params].filter(([k]) => k.startsWith(`${key}.`)).map(([, p]) => p);
    for (const p of found) {
      const combat = TALENT_COMBAT[p.talent];
      // Normal Attack rows are left to the app (normal / charged / plunging);
      // GO's Skill / Burst nodes that reuse them (Razor) would mislabel them.
      if (!combat || combat === "combat1" || !Number.isInteger(p.index)) continue;
      if (move === COMBAT_TYPE[combat]) continue;
      (out[combat] ??= {})[p.index + 1] ??= move;
    }
  };
  // dm.skill.normalHitArr[2] -> "skill.normalHitArr.[2]"
  const refsIn = (text) =>
    [...text.matchAll(/\bdm\.([\w.]+)((?:\[\d+\])*)/g)].map((m) => m[1] + m[2].replace(/\[(\d+)\]/g, ".[$1]"));
  // Rows an identifier stands for: the entries of dm.x.y.map((arr, i) => ...).
  const mappedRows = (node, text) => {
    for (let p = node.parent; p; p = p.parent) {
      if (!ts.isCallExpression(p) || !/\bdm\.[\w.]+\.map$/.test(p.expression.getText())) continue;
      const cb = p.arguments[0];
      const param = cb && (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) && cb.parameters[0]?.name.getText();
      if (!param || !new RegExp(`\\b${param}\\b`).test(text)) continue;
      const arr = p.expression.getText().replace(/^dm\./, "").replace(/\.map$/, "");
      return [...new Set([...params.keys()].filter((k) => k.startsWith(`${arr}.[`)).map((k) => k.slice(0, k.indexOf("]", arr.length) + 1)))];
    }
    return [];
  };
  const moveOf = (n) => {
    const fn = calleeName(n);
    if (fn === "plungingDmgNodes") return { move: "plunging", ref: n.arguments[1] };
    if (!(fn in MOVE_ARG)) return null;
    const m = n.arguments[MOVE_ARG[fn]];
    const move = m && ts.isStringLiteral(m) ? GO_MOVES[m.text] : null;
    return move ? { move, ref: n.arguments[fn === "customDmgNode" ? 0 : 1] } : null;
  };
  // Local helpers that wrap one (const leapDmg = (mult) => customDmgNode(..., 'plunging_impact')).
  const helpers = new Map();
  walk(sf, (n) => {
    if (!ts.isCallExpression(n)) return;
    const found = moveOf(n);
    if (!found?.ref) return;
    const text = found.ref.getText();
    const refs = refsIn(text);
    if (refs.length) return refs.forEach((r) => record(r, found.move));
    const rows = mappedRows(n, text);
    if (rows.length) return rows.forEach((r) => record(r, found.move));
    let fnNode = n.parent;
    while (fnNode && !ts.isArrowFunction(fnNode) && !ts.isFunctionDeclaration(fnNode)) fnNode = fnNode.parent;
    const holder = fnNode && (ts.isFunctionDeclaration(fnNode) ? fnNode : fnNode.parent);
    const name = holder && (ts.isVariableDeclaration(holder) || ts.isFunctionDeclaration(holder)) && holder.name?.getText();
    if (name) helpers.set(name, found.move);
  });
  walk(sf, (n) => {
    if (!ts.isCallExpression(n) || !helpers.has(calleeName(n))) return;
    for (const r of refsIn(n.arguments.map((a) => a.getText()).join(" "))) record(r, helpers.get(calleeName(n)));
  });
  return Object.keys(out).length ? out : null;
};

const hitTypes = {};
const reactionHits = {};
const selfInfusion = {};

const elementIn = (text, fallback) => {
  const m = text.match(/(?:constant|equalStr|greaterEqStr|compareEq)?\(?[^)]*?'(pyro|hydro|electro|cryo|anemo|geo|dendro)'/);
  return m ? m[1] : fallback;
};

const readSelfInfusion = (sf, decls) => {
  const ownEl = decls.get("elementKey");
  const charElement = ownEl && ts.isStringLiteral(ownEl) ? ownEl.text : null;
  const out = {};
  const mark = (type, el) => {
    if (el && el !== "physical" && !out[type]) out[type] = el;
  };
  walk(sf, (n) => {
    // infusion: { overridableSelf: x, nonOverridableSelf: y } outside teamBuff
    if (ts.isPropertyAssignment(n) && propName(n) === "infusion" && ts.isObjectLiteralExpression(n.initializer)) {
      let p = n.parent;
      while (p && !(ts.isPropertyAssignment(p) && propName(p) === "teamBuff")) p = p.parent;
      if (p) return;
      for (const prop of n.initializer.properties) {
        const key = propName(prop);
        if (key !== "overridableSelf" && key !== "nonOverridableSelf") continue;
        const node = ts.isPropertyAssignment(prop) ? prop.initializer : prop.name;
        if (gateOf(node, decls)?.c) continue;
        const el = elementIn(closureText(node, decls), charElement);
        for (const t of ["normal", "charged", "plunging"]) mark(t, el);
      }
    }
    // dmgNode('atk', mv, 'normal', { hit: { ele: ... } })
    if (ts.isCallExpression(n) && DMG_FNS.has(calleeName(n))) {
      const move = calleeName(n) === "plungingDmgNodes"
        ? "plunging"
        : n.arguments.map((a) => (ts.isStringLiteral(a) ? AUTO_MOVES[a.text] : null)).find(Boolean);
      if (!move) return;
      const extra = n.arguments
        .slice(1)
        .map((a) => (ts.isIdentifier(a) && decls.has(a.text) ? decls.get(a.text).getText() : a.getText()))
        .join("\n");
      const m = extra.match(/\bele:\s*([^\n}]+)/);
      if (!m) return;
      const eleExpr = m[1];
      if (/^\s*constant\('physical'\)/.test(eleExpr)) return;
      if (/input\.constellation/.test(eleExpr)) return;
      // Skip hits that only exist behind a gate in the enclosing expression:
      // Witch homework / locked passives, or a constellation.
      let anc = n.parent;
      for (let i = 0; anc && i < 4; i++, anc = anc.parent) {
        if (ts.isCallExpression(anc) && anc.arguments.slice(0, 2).some((a) => /Homework|lockedPassive|input\.constellation/i.test(a.getText())))
          return;
      }
      mark(move, elementIn(eleExpr, charElement));
    }
  });
  return out;
};

const charDir = join(SHEETS, "Characters");

// Support roles that aren't stat buffs: who heals, who creates shields
// (GO's healNode / shieldNode calls) and who grants interruption resistance
// (not modelled by GO; read from the game text). The talent text decides
// whether it reaches the party or only the character themself.
const TALENT_DB_KEY = { auto: "combat1", skill: "combat2", burst: "combat3", passive1: "passive1", passive2: "passive2", passive3: "passive3" };
const plainText = (t) => String(t ?? "").replace(/<[^>]*>/g, "").replace(/\*\*/g, "").replace(/\s+/g, " ");
const sectionText = (name, section) => {
  const m = section.match(/^constellation(\d)$/);
  if (m) return plainText(genshinData.constellations?.[name]?.[`c${m[1]}`]?.description);
  const k = TALENT_DB_KEY[section];
  // Labels too: some texts are cut short ("Lowest HP Character Additional Healing").
  const t = k ? genshinData.talents?.[name]?.[k] : null;
  return t ? plainText(t.description) + " " + plainText((t.attributes?.labels ?? []).map((l) => l.split("|")[0]).join(". ")) : "";
};
const PARTY_WORDS =
  /party members?|active characters?|the character's|characters within|nearby characters|all characters|teammates|other characters|\d+ \w+ characters|\b(a|the|connected|each) (nearby )?character\b|lowest HP character/i;
// A shield always protects whoever is on the field, so shields are party
// support, except ones that only exist while their maker holds a Skill.
const SELF_SHIELDS = new Set(["Beidou|skill", "Candace|skill", "Yun Jin|skill", "Kaeya|constellation4"]);
// Grouping: talents that pull enemies together ("pulls in nearby objects
// and opponents", "sucks in opponents"). Matches the wiki's Vacuum Field
// list; "Gathering the might of..." plunge texts and "pulling back" aren't it.
const GROUPING_VERB = /\b(pull(s|ing)?|suck(s|ing)?|draw(s|ing)? in|attract(s|ing)?)\b/i;
const isTaunt = (sentence) => /\btaunt/i.test(sentence) && /\b(opponents?|enem(y|ies))\b/i.test(sentence);
const isGrouping = (sentence) =>
  !isTaunt(sentence) &&
  GROUPING_VERB.test(sentence) &&
  /\b(opponents|enemies)\b/i.test(sentence) &&
  !/pulling back|^\s*Gathering/i.test(sentence);
const INTERRUPT = /[^.]*(interruption resistance|resistance to interruption|resistance against interruption|interruption RES)[^.]*\./gi;
const supportRoles = (name, sf) => {
  const out = [];
  const seen = new Set();
  const add = (stat, section) => {
    const k = `${stat}|${section}`;
    if (seen.has(k)) return;
    seen.add(k);
    const constellation = /^constellation(\d)$/.test(section) ? Number(section.slice(-1)) : null;
    const text = sectionText(name, section);
    // Heals: party unless the text only talks about the character themself.
    const party =
      stat === "shields" ? !SELF_SHIELDS.has(`${name}|${section}`) : stat === "interruptionRes" || !text || PARTY_WORDS.test(text);
    out.push({ stat, talent: section, constellation, party });
  };
  walk(sf, (n) => {
    if (!ts.isCallExpression(n)) return;
    const callee = calleeName(n);
    const stat = /^healNode/.test(callee) ? "heals" : /^shieldNode/.test(callee) ? "shields" : null;
    if (!stat) return;
    const txt = n.getText();
    const m = txt.match(/\bdm\.(skill|burst|passive[123]|lockedPassive|constellation[1-6])\b/) ?? txt.match(/'(skill|burst)'\s*\)?\s*$/);
    if (m) add(stat, m[1]);
  });
  for (const section of ["auto", "skill", "burst", "passive1", "passive2", "passive3", ...[1, 2, 3, 4, 5, 6].map((c) => `constellation${c}`)]) {
    // Description only (labels don't describe effects).
    const m = section.match(/^constellation(\d)$/);
    const desc = m
      ? plainText(genshinData.constellations?.[name]?.[`c${m[1]}`]?.description)
      : plainText(genshinData.talents?.[name]?.[TALENT_DB_KEY[section]]?.description);
    const sentences = desc.split(/(?<=\.)\s+/);
    for (const [stat, test] of [["grouping", isGrouping], ["taunt", isTaunt]]) {
      if (!sentences.some(test) || seen.has(`${stat}|${section}`)) continue;
      seen.add(`${stat}|${section}`);
      out.push({ stat, talent: section, constellation: m ? Number(m[1]) : null, party: true });
    }
    for (const sentence of sectionText(name, section).match(INTERRUPT) ?? []) {
      const k = `interruptionRes|${section}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({
        stat: "interruptionRes",
        talent: section,
        constellation: /^constellation(\d)$/.test(section) ? Number(section.slice(-1)) : null,
        party: PARTY_WORDS.test(sentence),
      });
    }
  }
  return out;
};
const travelerName = (key) => {
  const m = key.match(/^Traveler(Anemo|Geo|Electro|Dendro|Hydro|Pyro|Cryo)F$/);
  return m ? `Traveler (${m[1]})` : null;
};
let charSheets = 0;
for (const key of readdirSync(charDir)) {
  const dir = join(charDir, key);
  if (!statSync(dir).isDirectory() || key === "Traveler") continue;
  if (/^Traveler.*M$/.test(key)) continue; // F and M sheets are identical
  let file = join(dir, "index.tsx");
  let name = charNames[key];
  if (key.startsWith("Traveler")) {
    name = travelerName(key);
    const elementFile = readdirSync(dir).find((f) => f !== "index.tsx" && f.endsWith(".tsx"));
    if (!name || !elementFile) continue;
    file = join(dir, elementFile);
  }
  if (!existsSync(file)) continue;
  if (!name) {
    warnings.push(`No display name for GO character ${key}`);
    continue;
  }
  charSheets++;
  const sf = parse(file);
  const decls = collectDecls(sf);
  const sections = readSections(sf, /TalentSheet/);
  const infusion = readSelfInfusion(sf, decls);
  if (Object.keys(infusion).length) selfInfusion[name] = infusion;
  const rh = readReactionHits(sf, decls);
  if (rh) reactionHits[name] = rh;
  const ht = readHitTypes(sf, decls);
  if (ht) hitTypes[name] = ht;
  // Party buffs, then what the kit gives the character themself (the premod /
  // total sections outside teamBuff), shown when they are the target.
  const split = (entries) => entries.flatMap((e) => splitSum(e.node, decls).map((node) => ({ ...e, node })));
  const own = readSelfBuff(sf, decls, /^dataObjForCharacterSheet$/);
  for (const { stat, node, self } of [...split(readTeamBuff(sf, decls)), ...split(own).map((e) => ({ ...e, self: true }))]) {
    const gate = gateOf(node, decls);
    // The talent whose numbers the buff reads (dm.passive2.x, dm.burst.y) is
    // the strongest signal when it's unambiguous.
    const dmSections = new Set(
      [...closureText(node, decls).matchAll(/\bdm\.(skill|burst|passive[123]|lockedPassive|constellation[1-6])\b/g)].map((m) => m[1]),
    );
    const dmSection = dmSections.size === 1 ? [...dmSections][0] : null;
    let talent;
    let constellation = null;
    if (gate?.c) {
      talent = `constellation${gate.c}`;
      constellation = gate.c;
    } else if (dmSection && !dmSection.startsWith("constellation")) talent = dmSection;
    else if (gate?.asc) talent = gate.asc >= 4 ? "passive2" : "passive1";
    else talent = findSection(node, decls, sections, CHAR_SECTION_ORDER) ?? dmSection ?? "kit";
    if (!constellation && /^constellation(\d)$/.test(talent)) constellation = Number(talent.slice(-1));
    if (self) {
      pushBuff({ sourceType: "character", source: name, goKey: key, talent, constellation, stat, self: true, ...selfReqOf(node, decls), ...riteOf(node, decls) });
      continue;
    }
    // "Party members other than X" / "while X is off-field, the active
    // character...": the buff never reaches its own source.
    // (`unequal(..., key, 1)` is only a counter inside an either/or, as in
    // Nahida's A1, and doesn't exclude her.)
    const notSelf = /unequal\(\s*(?:(?:target\.charKey|input\.activeCharKey)\s*,\s*key|key\s*,\s*(?:target\.charKey|input\.activeCharKey))\s*,(?!\s*1\s*\))/.test(
      closureText(node, decls),
    );
    pushBuff({ sourceType: "character", source: name, goKey: key, talent, constellation, stat, ...(notSelf ? { notSelf: true } : {}), ...reqOf(node, decls), ...riteOf(node, decls) });
  }
  for (const r of supportRoles(name, sf))
    pushBuff({ sourceType: "character", source: name, goKey: key, talent: r.talent, constellation: r.constellation, stat: r.stat, ...(r.party ? {} : { self: true }) });
}

const weaponDir = join(SHEETS, "Weapons");
let weaponSheets = 0;
for (const type of readdirSync(weaponDir)) {
  const typeDir = join(weaponDir, type);
  if (!statSync(typeDir).isDirectory()) continue;
  for (const key of readdirSync(typeDir)) {
    const file = join(typeDir, key, "index.tsx");
    if (!existsSync(file)) continue;
    weaponSheets++;
    const name = weaponNames[key];
    if (!name) {
      warnings.push(`No display name for GO weapon ${key}`);
      continue;
    }
    const sf = parse(file);
    const decls = collectDecls(sf);
    for (const { stat, node } of readTeamBuff(sf, decls))
      pushBuff({ sourceType: "weapon", source: name, goKey: key, talent: "weapon", constellation: null, stat, ...reqOf(node, decls), ...riteOf(node, decls) });
    // A weapon that groups enemies (The Viridescent Hunt's Cyclone).
    const wText = plainText(genshinData.weapons?.[name]?.r1?.description ?? genshinData.weapons?.[name]?.effect);
    if (wText.split(/(?<=\.)\s+/).some(isGrouping))
      pushBuff({ sourceType: "weapon", source: name, goKey: key, talent: "weapon", constellation: null, stat: "grouping" });
    for (const { stat, node } of readSelfBuff(sf, decls))
      pushBuff({ sourceType: "weapon", source: name, goKey: key, talent: "weapon", constellation: null, stat, self: true, ...selfReqOf(node, decls), ...riteOf(node, decls) });
  }
}

const artifactDir = join(SHEETS, "Artifacts");
let artifactSheets = 0;
for (const key of readdirSync(artifactDir)) {
  const file = join(artifactDir, key, "index.tsx");
  if (!existsSync(file)) continue;
  artifactSheets++;
  const name = artifactNames[key];
  if (!name) {
    warnings.push(`No display name for GO artifact ${key}`);
    continue;
  }
  const sf = parse(file);
  const decls = collectDecls(sf);
  const sections = readSections(sf, /SetEffectSheet/);
  for (const { stat, node } of readTeamBuff(sf, decls)) {
    const gate = gateOf(node, decls);
    const pieces = gate?.set ?? (findSection(node, decls, sections, ["4", "2"]) === "2" ? 2 : 4);
    pushBuff({ sourceType: "artifact", source: name, goKey: key, talent: `set${pieces}`, constellation: null, stat, ...reqOf(node, decls), ...riteOf(node, decls) });
  }
  for (const { stat, node } of readSelfBuff(sf, decls)) {
    const gate = gateOf(node, decls);
    const pieces = gate?.set ?? (findSection(node, decls, sections, ["4", "2"]) === "2" ? 2 : 4);
    pushBuff({ sourceType: "artifact", source: name, goKey: key, talent: `set${pieces}`, constellation: null, stat, self: true, ...selfReqOf(node, decls), ...riteOf(node, decls) });
  }
}

// ---------------------------------------------------------------------------
// Party buffs GO doesn't model (no teamBuff entry), written from the game
// text. Found by checking every ability's text with a local model; each was
// confirmed against the text by hand. energyRestore = flat Energy given to
// others; burstCdRed = Elemental Burst cooldown cut for others.
// ---------------------------------------------------------------------------

const EXTRA_BUFFS = [
  // A4 Aspect Sigil: the active member restores 3 Energy on Normal/Charged/Plunging hits.
  ["character", "Ororon", "passive2", null, "energyRestore"],
  // C1: an active character with Coordinated Tactics (Pyro/Electro-only party) recovers 6 Energy on Overloaded.
  ["character", "Chevreuse", "constellation1", 1, "energyRestore", { elements: ["pyro", "electro"] }],
  // C4: 3 Energy to all nearby party members except Cyno on Electro reactions.
  ["character", "Cyno", "constellation4", 4, "energyRestore"],
  // A4: Charged Attack CRITs give all party members 2 Energy.
  ["character", "Klee", "passive2", null, "energyRestore"],
  // A4: Tengu Juurai: Ambush restores 1.2 Energy per 100% ER to all party members.
  ["character", "Kujou Sara", "passive2", null, "energyRestore"],
  // Burst: Musou Isshin hits regenerate Energy for all nearby party members.
  ["character", "Raiden Shogun", "burst", null, "energyRestore"],
  // C6: Musou Isshin hits cut other party members' Burst CD by 1s (up to 5 times).
  ["character", "Raiden Shogun", "constellation6", 6, "burstCdRed"],
  // A4: 15 Energy to party members of the element Wind's Grand Ode absorbed.
  ["character", "Venti", "passive2", null, "energyRestore"],
  // C4: while off-field, overflow healing gives all party members 10% ATK SPD.
  ["character", "Wriothesley", "constellation4", 4, "atkSPD_"],
  // C4: the active character in the Turbo Drill Field gains up to 20% DEF.
  ["character", "Kachina", "constellation4", 4, "def_"],
  // Heals GO doesn't model as party buffs.
  // A4: during Warming Up (after a Nightsoul Burst), heals the active character
  // for 60% of her ATK when she restores Nightsoul points.
  ["character", "Iansan", "passive2", null, "heals"],
  // A1: Normal Attack hits have a 50% chance to heal all party members.
  ["character", "Jean", "passive1", null, "heals"],
  // A1: heals all characters for 300 HP when she triggers Swirl while active.
  ["character", "Sayu", "passive1", null, "heals"],
  // C6: Normal Attack hits heal all nearby party members for 4% of Dori's Max HP.
  ["character", "Dori", "constellation6", 6, "heals"],
  // C6: heals nearby party members for 120% of her DEF every 1.5s.
  ["character", "Xilonen", "constellation6", 6, "heals"],
  // C6: restores HP for the active character based on 7.5% of Yaoyao's Max HP.
  ["character", "Yaoyao", "constellation6", 6, "heals"],
  // A1: a shattered or expiring Rain Sword heals the current character for 6% of Xingqiu's Max HP.
  ["character", "Xingqiu", "passive1", null, "heals"],
  // 4pc: 2 Energy every 2s for 6s to all party members except the wearer after a Burst.
  ["artifact", "The Exile", "set4", null, "energyRestore"],
  // 4pc: 3 Energy to Bow and Catalyst users on picking up particles.
  ["artifact", "Scholar", "set4", null, "energyRestore", { weapons: ["bow", "catalyst"] }],
  // Passive: after a Burst, all party members regenerate 4% HP every 2s for 6s.
  ["weapon", "Prototype Amber", "weapon", null, "heals"],
  // Passive: 6 Energy to the other party members after a Cryo/Hydro-related reaction.
  ["weapon", "Frostbreath", "weapon", null, "energyRestore"],
  // A4: characters healed by Seamless Shields gain Burning/Bloom/Hyperbloom/Burgeon,
  // Lunar-Bloom and Aggravate/Spread DMG from Baizhu's Max HP (GO only displays it).
  ...["burning", "bloom", "hyperbloom", "burgeon", "lunarbloom", "aggravate", "spread"].map((r) => ["character", "Baizhu", "passive2", null, `${r}_dmg_`]),
];
for (const [sourceType, source, talent, constellation, stat, requires] of EXTRA_BUFFS)
  pushBuff({ sourceType, source, goKey: source, talent, constellation, stat, ...(requires ? { requires } : {}) });

// ---------------------------------------------------------------------------
// Witch passives (GO `lockedPassive`)
// ---------------------------------------------------------------------------

const toPlainText = (desc) => {
  const lines = [];
  for (const v of Object.values(desc ?? {})) {
    for (const s of Array.isArray(v) ? v : [v]) {
      const line = String(s)
        .replace(/<br\s*\/?>/g, "")
        .replace(/<[^>]+>/g, "")
        .trim();
      lines.push(line);
    }
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
};

const hexerei = {};
const revelation = {};
// The Traveler's "Foreign ..." passive (Foreign Adamantine, Foreign
// Permafrost...) sits in GO's lockedPassive slot too, but isn't a Witch
// passive. Keyed by form, from the F sheets (M is identical).
const travelerPassives = {};
for (const file of readdirSync(LOCALE)) {
  const m = file.match(/^char_(.+)_gen\.json$/);
  const tm = m?.[1].match(/^Traveler(Anemo|Geo|Electro|Dendro|Hydro|Pyro|Cryo)F$/);
  if (tm) {
    const locked = readJson(join(LOCALE, file)).lockedPassive;
    if (locked?.name) travelerPassives[`Traveler (${tm[1]})`] = { name: locked.name, description: toPlainText(locked.description) };
    continue;
  }
  if (!m || m[1].startsWith("Traveler")) continue;
  const locked = readJson(join(LOCALE, file)).lockedPassive;
  if (!locked?.name) continue;
  const name = charNames[m[1]];
  if (!name) {
    warnings.push(`No display name for GO character ${m[1]} (lockedPassive)`);
    continue;
  }
  const description = toPlainText(locked.description);
  if (locked.name.startsWith("Witch's Eve Rite")) {
    hexerei[name] = { name: locked.name, description };
  } else {
    const title = locked.name.startsWith("Witch's") ? locked.name : `Witch's Revelation: ${locked.name}`;
    revelation[name] = { name: title, description };
  }
}

// ---------------------------------------------------------------------------
// Cross-check against genshin-db and write
// ---------------------------------------------------------------------------

const known = new Set([...genshinData.characterNames, ...Object.keys(genshinData.weapons ?? {}), ...Object.keys(genshinData.artifacts ?? {})]);
for (const t of ["Traveler (Anemo)", "Traveler (Geo)", "Traveler (Electro)", "Traveler (Dendro)", "Traveler (Hydro)", "Traveler (Pyro)", "Traveler (Cryo)"]) known.add(t);
const unmatched = [...new Set(buffs.map((b) => b.source))].filter((s) => !known.has(s));
for (const s of unmatched) warnings.push(`GO source "${s}" has no matching genshin-db entry (buffs still listed)`);

const goCharNames = new Set(Object.values(charNames));
const missingInGo = genshinData.characterNames.filter((n) => !goCharNames.has(n) && !/^(Aether|Lumine|Manekin|Manekina)$/.test(n));
for (const n of missingInGo) warnings.push(`genshin-db character "${n}" is not in Genshin Optimizer yet`);

// Lunar and Stellar reactions only happen with an enabler in the party: a
// character whose passive converts the ordinary reaction ("When a party
// member triggers an Electro-Charged reaction, it will be converted into the
// Lunar-Charged reaction"; "...Superconduct or Cryo Swirl reaction, it
// becomes a Stellar-Conduct or Stellar Swirl reaction instead").
const SPECIAL_REACTION_NAMES = {
  "lunar-charged": "lunarcharged",
  "lunar-bloom": "lunarbloom",
  "lunar-crystallize": "lunarcrystallize",
  "stellar-conduct": "stellarconduct",
  "stellar swirl": "stellarswirl",
};
const reactionEnablers = {};
for (const [name, talents] of Object.entries(genshinData.talents ?? {})) {
  for (const t of Object.values(talents ?? {})) {
    for (const sentence of plainText(t?.description).split(/(?<=\.)\s+/)) {
      // "converted into" (Flins), "becomes" (Odette), "changed to" (Mitya, Vesna).
      const CONVERTS = /converted into|converted to|becomes|changed into|changed to|turned into|turns into/i;
      if (!/party member/i.test(sentence) || !CONVERTS.test(sentence)) continue;
      const after = sentence.split(CONVERTS)[1] ?? "";
      for (const m of after.matchAll(/Lunar-(Charged|Bloom|Crystallize)|Stellar-Conduct|Stellar Swirl/gi)) {
        const key = SPECIAL_REACTION_NAMES[m[0].toLowerCase()];
        if (!key) continue;
        (reactionEnablers[key] ??= []);
        if (!reactionEnablers[key].includes(name)) reactionEnablers[key].push(name);
      }
    }
  }
}
for (const list of Object.values(reactionEnablers)) list.sort();

buffs.sort((a, b) => a.sourceType.localeCompare(b.sourceType) || a.source.localeCompare(b.source) || a.talent.localeCompare(b.talent) || a.stat.localeCompare(b.stat));
for (const b of buffs) delete b.goKey;

const out = {
  source: { repo: GO_REPO, commit: goCommit, commitDate: goCommitDate, license: "MIT" },
  buffs,
  witch: { hexerei, revelation },
  travelerPassives,
  selfInfusion,
  reactionHits,
  hitTypes,
  reactionEnablers,
};
writeFileSync(OUT_PATH, JSON.stringify(out, null, 1) + "\n");

const statCounts = {};
for (const b of buffs) statCounts[b.stat] = (statCounts[b.stat] ?? 0) + 1;
console.log(`GO ${goCommit.slice(0, 10)} (${goCommitDate})`);
console.log(`Sheets: ${charSheets} characters, ${weaponSheets} weapons, ${artifactSheets} artifact sets`);
console.log(`Party buffs: ${buffs.length} (${new Set(buffs.map((b) => b.source)).size} sources)`);
console.log(`Restricted buffs: ${buffs.filter((b) => b.requires).map((b) => `${b.source}/${b.talent}/${b.stat}=${JSON.stringify(b.requires)}`).join("  ")}`);
console.log(`Reaction hits: ${Object.entries(reactionHits).map(([n, r]) => `${n}(${Object.values(r).reduce((a, x) => a + Object.keys(x).length, 0)})`).join(", ")}`);
console.log(`Self-infusing kits: ${Object.keys(selfInfusion).length}`);
console.log(`Reaction enablers: ${Object.entries(reactionEnablers).map(([r, n]) => `${r}=${n.join("/")}`).join("  ")}`);
console.log(`Witch passives: ${Object.keys(hexerei).length} Hexerei, ${Object.keys(revelation).length} Revelation`);
if (process.argv.includes("--stats"))
  console.log(Object.entries(statCounts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join("  "));
for (const w of warnings) console.warn(`warn: ${w}`);
console.log(`Wrote ${OUT_PATH}`);
