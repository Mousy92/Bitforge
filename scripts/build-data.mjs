#!/usr/bin/env node
// Build a slim BitForge dataset from the BitCraft_GameData "cereal/cs" static tables.
//
// Usage:
//   node scripts/build-data.mjs [path-to-gamedata-static-dir]
//
// The source tables live in the community repo BitCraftToolBox/BitCraft_GameData
// on the `cereal/cs` branch, under /static. Clone it and point this script at that
// folder (or set GAMEDATA_DIR). It writes a compact public/data/gamedata.json that
// the app loads at runtime.
//
// Output schema (keys kept short on purpose — this ships to the browser):
//   {
//     generatedAt, sourceCommit,
//     skills:    { [id]: name },
//     items:     { ["i"+id | "c"+id]: { n, t(ier), tag, r(arity), ic(on) } },
//     buildings: [ { id, n, desc, cat, ic, recipe } ],   // recipe may be null
//     recipes:   { [outputKey]: [ recipe, ... ] }         // crafting recipes by output item
//   }
// where a recipe is: { sk(ill), lv(level), bt(buildingType|0), bl(buildingTier|0),
//                      out(putQty), act(ions), mats: [ [kind, id, qty], ... ] }
// and kind is "i" (item) or "c" (cargo).

import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";

const SRC =
  process.argv[2] ||
  process.env.GAMEDATA_DIR ||
  "/home/user/bitcrafttoolbox/bitcraft_gamedata/static";

const OUT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  "../public/data/gamedata.json"
);

function load(name) {
  const p = path.join(SRC, `${name}.json`);
  if (!fs.existsSync(p)) {
    throw new Error(`Missing table: ${p}\nPoint this script at the gamedata /static dir.`);
  }
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

function sourceCommit() {
  try {
    return execSync("git rev-parse HEAD", { cwd: SRC, stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim()
      .slice(0, 12);
  } catch {
    return "unknown";
  }
}

const KIND = { Item: "i", Cargo: "c" };

console.log(`Reading tables from ${SRC} ...`);

const skillDesc = load("skill_desc");
const itemDesc = load("item_desc");
const cargoDesc = load("cargo_desc");
const buildingDesc = load("building_desc");
const constructionRecipes = load("construction_recipe_desc");
const craftingRecipes = load("crafting_recipe_desc");
const buildingTypes = load("building_type_desc");
const itemListDesc = load("item_list_desc");
const extractionRecipes = load("extraction_recipe_desc");
const resourceDesc = load("resource_desc");
const foodDesc = load("food_desc");
const buffDesc = load("buff_desc");

// ---- resolve "output token" recipe products ---------------------------------
// Many production recipes (smelting, refining, cooking) don't output the real
// item directly; they output a token item whose `item_list_id` points at an
// item_list of possible yields. The base item is the one guaranteed across every
// possibility. We resolve those so the recipe attaches to the real item instead
// of a dead-end "X Output" token.
const itemDescById = new Map(itemDesc.map((i) => [i.id, i]));
const itemListById = new Map(itemListDesc.map((l) => [l.id, l]));

function resolveOutputToken(stack) {
  if (stack.item_type !== "Item") return null;
  const it = itemDescById.get(stack.item_id);
  if (!it || !it.item_list_id) return null;
  const list = itemListById.get(it.item_list_id);
  if (!list || !Array.isArray(list.possibilities) || !list.possibilities.length) return null;

  // Items guaranteed in EVERY possibility (intersection), with a representative qty.
  let guaranteed = null;
  const qtyOf = new Map();
  for (const poss of list.possibilities) {
    const here = new Set();
    for (const it2 of poss.items || []) {
      const k = `${it2.item_type === "Cargo" ? "c" : "i"}${it2.item_id}`;
      here.add(k);
      if (!qtyOf.has(k)) qtyOf.set(k, it2.quantity || 1);
    }
    guaranteed = guaranteed === null ? here : new Set([...guaranteed].filter((k) => here.has(k)));
  }
  if (guaranteed && guaranteed.size === 1) {
    const k = [...guaranteed][0];
    return { key: k, perQty: qtyOf.get(k) || 1 };
  }
  // Fallback: the highest-probability possibility that yields a single item.
  let best = null;
  for (const poss of list.possibilities) {
    if ((poss.items || []).length === 1 && (!best || poss.probability > best.probability)) best = poss;
  }
  if (best) {
    const it2 = best.items[0];
    return { key: `${it2.item_type === "Cargo" ? "c" : "i"}${it2.item_id}`, perQty: it2.quantity || 1 };
  }
  return null;
}

// Membership sets so we can self-heal cross-namespace references: the game data
// sometimes lists a cargo id inside an item-stack array (and in theory vice versa).
// ~494 such entries exist; resolving them against the real tables fixes all of them.
const itemIdSet = new Set(itemDesc.map((i) => i.id));
const cargoIdSet = new Set(cargoDesc.map((c) => c.id));
function resolveKind(declaredType, id) {
  const k = KIND[declaredType] || "i";
  if (k === "i" && !itemIdSet.has(id) && cargoIdSet.has(id)) return "c";
  if (k === "c" && !cargoIdSet.has(id) && itemIdSet.has(id)) return "i";
  return k;
}
const mat = (s) => [resolveKind(s.item_type, s.item_id), s.item_id, s.quantity];

// Exact item-tag -> profession overrides for RAW materials, checked before the
// keyword rules. Use these for domain corrections where a tag is authoritative.
const TAG_PROFESSION = {
  Straw: "Farming", // straw is a farming byproduct, not a foraged plant
  "Crop Oil": "Farming", // crop oil is gathered as a byproduct of farming starbulbs
};

// Item tags that are actually GATHERED byproducts, even though the raw data lists
// a (misleading) crafting recipe for them. We drop those recipes so the item is
// treated as a raw material you gather, not something you craft from inputs.
const RAW_BYPRODUCT_TAGS = new Set([
  "Crop Oil", // comes from harvesting starbulbs, like straw from grain
]);

// Keyword -> gathering profession, for raw materials that no recipe produces.
// Best-effort; anything unmatched falls into the "Raw / Gathered" bucket in the UI.
const GATHER_RULES = [
  [/log|wood|timber|stick|bark|sap|branch|plank|lumber|trunk/i, "Forestry"],
  [/ore|stone|rock|boulder|clay|salt|coal|flint|gem|crystal|sand|ingot|metal/i, "Mining"],
  [/fiber|plant|flower|blossom|herb|berry|mushroom|moss|root|leaf|reed|cotton|nut|seed/i, "Foraging"],
  [/hide|pelt|leather|meat|bone|carcass|fur|animal|feather/i, "Hunting"],
  [/fish|shell|clam|crab|seaweed|pearl|bait/i, "Fishing"],
  [/crop|grain|wheat|vegetable|fruit|wool|milk|egg|straw/i, "Farming"],
  [/hexite|shard|ancient/i, "Hexite Gathering"],
];
function gatherProfession(name, tag) {
  if (tag && TAG_PROFESSION[tag]) return TAG_PROFESSION[tag];
  const hay = `${tag} ${name}`;
  for (const [re, prof] of GATHER_RULES) if (re.test(hay)) return prof;
  return "";
}

// ---- skills (professions) ----
const skills = {};
for (const s of skillDesc) {
  if (s.name && s.name !== "ANY") skills[s.id] = s.name;
}

// ---- building type names (for "crafted at") ----
const buildingTypeName = {};
for (const bt of buildingTypes) buildingTypeName[bt.id] = bt.name;

// ---- items + cargo, merged into one lookup with prefixed keys ----
const items = {};
const cleanName = (n) => (typeof n === "string" ? n.trim() : "");
for (const it of itemDesc) {
  const n = cleanName(it.name);
  if (!n || n === "{0}") continue;
  items[`i${it.id}`] = {
    n,
    t: it.tier,
    tag: it.tag || "",
    r: it.rarity || "",
    ic: it.icon_asset_name || "",
  };
}
for (const cg of cargoDesc) {
  const n = cleanName(cg.name);
  if (!n) continue;
  items[`c${cg.id}`] = {
    n,
    t: cg.tier,
    tag: cg.tag || "",
    r: cg.rarity || "",
    ic: cg.icon_asset_name || "",
  };
}

// Drop internal recipe-output tokens ("X Output" / "X Experiment" with an
// item_list) from the searchable item set — they aren't real inventory items.
let droppedTokens = 0;
for (const key of Object.keys(items)) {
  if (key[0] !== "i") continue;
  const it = itemDescById.get(+key.slice(1));
  if (it && it.item_list_id && /(?: Output| Experiment)$/.test(it.name.trim())) {
    delete items[key];
    droppedTokens++;
  }
}

// ---- crafting recipes, indexed by the item they produce ----
// Many recipes share an output; we keep them all so the planner can offer choices.
const recipes = {};
let recipeCount = 0;
for (const r of craftingRecipes) {
  const outputs = r.crafted_item_stacks || [];
  if (!outputs.length) continue;

  const mats = [];
  for (const s of r.consumed_item_stacks || []) mats.push(mat(s));
  for (const s of r.consumed_cargo_stacks || []) mats.push(mat(s));
  if (!mats.length) continue; // nothing consumed -> not a useful crafting node

  const lvl = (r.level_requirements || [])[0] || {};
  const bq = r.building_requirement || {};

  // One recipe can yield several outputs (e.g. byproducts). Index under each,
  // resolving output tokens to their real guaranteed product.
  for (const out of outputs) {
    const tok = resolveOutputToken(out);
    const outKey = tok ? tok.key : `${resolveKind(out.item_type, out.item_id)}${out.item_id}`;
    // Skip recipes for items that are really gathered byproducts (e.g. crop oil).
    if (RAW_BYPRODUCT_TAGS.has(items[outKey]?.tag)) continue;
    const outQty = (out.quantity || 1) * (tok ? tok.perQty : 1);
    const recipe = {
      sk: lvl.skill_id || 0,
      lv: lvl.level || 0,
      bt: bq.building_type || 0,
      bl: bq.tier || 0,
      out: outQty,
      act: r.actions_required || 0,
      mats,
    };
    (recipes[outKey] ||= []).push(recipe);
    recipeCount++;
  }
}

// ---- drop "un-refine" recipes ----------------------------------------------
// Some items can be made from their own refined form (e.g. Rough Leather from
// Refined Rough Leather, which is itself 5 Rough Leather + Leather Treatment).
// That's a refine/unrefine cycle: picking it as the default recipe makes the
// planner expand the base item back through the refined recipe, dragging its
// extra inputs (leather treatment) into everything. Drop these so the real
// production recipe (e.g. from a tanned pelt) is used.
let droppedUnrefine = 0;
for (const key of Object.keys(recipes)) {
  const on = items[key]?.n;
  if (!on) continue;
  const refinedName = `Refined ${on}`;
  const kept = recipes[key].filter((r) => !r.mats.some(([k, id]) => items[`${k}${id}`]?.n === refinedName));
  if (kept.length && kept.length !== recipes[key].length) {
    droppedUnrefine += recipes[key].length - kept.length;
    recipes[key] = kept;
  }
}

// ---- drop Sand <- River Muck recipes ---------------------------------------
// Sand (tag "Sand") has a recipe that turns 1 River Muck (tag "Sift") into it.
// Players gather sand directly (it drops ~98% from the "Sand Output" sift and
// ~1% from plain gathering), and don't stock River Muck as an intermediate, so
// expanding sand into muck just litters plans with a material nobody has. Drop
// those recipes so each Sand tier is treated as a gathered leaf.
let droppedSand = 0;
for (const key of Object.keys(recipes)) {
  if (items[key]?.tag !== "Sand") continue;
  const kept = recipes[key].filter((r) => !r.mats.every(([k, id]) => items[`${k}${id}`]?.tag === "Sift"));
  if (kept.length !== recipes[key].length) {
    droppedSand += recipes[key].length - kept.length;
    if (kept.length) recipes[key] = kept;
    else delete recipes[key];
  }
}

// ---- alias dead-end materials to their craftable same-name twin -------------
// BitCraft stores many items twice: a base/inventory id (what recipes consume)
// and a separate id that the crafting recipe actually produces. When a consumed
// id has no recipe of its own but a same-name item does, we point it at the
// craftable one so the material tree doesn't dead-end. Without this, research
// books, study journals, ingots, cloth, etc. looked like raw materials and their
// basic ingredients went missing (~4.9k references across all recipes).
const craftableByName = {};
for (const key of Object.keys(recipes)) {
  const n = items[key]?.n;
  if (n && !(n in craftableByName)) craftableByName[n] = key;
}
const aliasMap = {};
for (const [key, it] of Object.entries(items)) {
  if (recipes[key]) continue; // already craftable on its own
  const twin = craftableByName[it.n];
  if (twin && twin !== key) aliasMap[key] = twin;
}
const aliasCount = Object.keys(aliasMap).length;
function applyAlias(mats) {
  const merged = {};
  for (const [k, id, q] of mats) {
    const ak = aliasMap[`${k}${id}`] || `${k}${id}`;
    merged[ak] = (merged[ak] || 0) + q;
  }
  return Object.entries(merged).map(([key, q]) => [key[0], +key.slice(1), q]);
}
for (const recs of Object.values(recipes)) for (const r of recs) r.mats = applyAlias(r.mats);

// ---- strip packaging (pack <-> unpack) cycles -------------------------------
// BitCraft lets you pack a bulk resource into a cargo "package" and unpack it.
// That shows up as two reciprocal single-material recipes:
//   Package  (out 1)   <- 100x Base
//   Base     (out 100) <- 1x  Package
// Left in, these create infinite cycles and double-counted totals. We detect the
// pair, record how many base units a package holds, delete BOTH recipes, then
// rewrite every material reference to a package into its base units. After this
// the material graph is entirely in gather/craft units (logs, fiber, ...), with
// packages removed from planning.
const singleMatRecipe = (key) =>
  (recipes[key] || []).find((r) => r.mats.length === 1);

const packaging = {}; // packageKey -> { base, per }  (per = base units in one package)
for (const [key, recs] of Object.entries(recipes)) {
  for (const r of recs) {
    if (r.mats.length !== 1) continue;
    const [mk, mid, mq] = r.mats[0];
    const matKey = `${mk}${mid}`;
    const back = singleMatRecipe(matKey);
    if (!back) continue;
    const [bk, bid] = back.mats[0];
    if (`${bk}${bid}` !== key) continue; // not reciprocal
    // reciprocal pair found. The "package" is the side produced one-at-a-time.
    if (r.out === 1 && mq > 1) {
      packaging[key] = { base: matKey, per: mq, skill: r.sk }; // this recipe packs
    }
  }
}

function stripPackagingRecipe(key) {
  const recs = recipes[key];
  if (!recs) return;
  const kept = recs.filter((r) => {
    if (r.mats.length !== 1) return true;
    const mk = `${r.mats[0][0]}${r.mats[0][1]}`;
    // drop if this is a pack recipe (key is a package) or an unpack recipe
    // (its single material is a package)
    return !(packaging[key] || packaging[mk]);
  });
  if (kept.length) recipes[key] = kept;
  else delete recipes[key];
}
for (const key of Object.keys(recipes)) stripPackagingRecipe(key);

// Record the gather skill a package's base came from, so attribution is exact.
for (const { base, skill } of Object.values(packaging)) {
  const it = items[base];
  if (it && !recipes[base] && skill && skills[skill]) it.gp = skills[skill];
}

// Rewrite a material list: alias dead-end twins, then expand any package
// reference into base units.
function rewriteMats(mats) {
  mats = applyAlias(mats);
  const out = [];
  for (let [k, id, q] of mats) {
    let key = `${k}${id}`;
    let guard = 0;
    while (packaging[key] && guard++ < 10) {
      const p = packaging[key];
      q *= p.per;
      key = p.base;
      k = key[0];
      id = +key.slice(1);
    }
    out.push([k, id, q]);
  }
  // merge duplicates that collapsed to the same base
  const merged = {};
  for (const [k, id, q] of out) merged[`${k}${id}`] = (merged[`${k}${id}`] || 0) + q;
  return Object.entries(merged).map(([key, q]) => [key[0], +key.slice(1), q]);
}
for (const recs of Object.values(recipes))
  for (const r of recs) r.mats = rewriteMats(r.mats);

// ---- tag a gathering profession onto raw items (those no recipe produces) ----
// Craftables carry their producing skill via recipes[key][0].sk at runtime; raw
// materials get a best-effort gather profession so the by-profession view is complete.
let taggedRaw = 0;
for (const [k, it] of Object.entries(items)) {
  if (recipes[k]) continue; // craftable -> skill comes from its recipe
  const gp = gatherProfession(it.n, it.tag);
  if (gp) {
    it.gp = gp;
    taggedRaw++;
  }
}

// ---- buildings with their construction recipe ----
const recipeByBuilding = {};
for (const cr of constructionRecipes) {
  if (cr.building_description_id) recipeByBuilding[cr.building_description_id] = cr;
}

const buildings = [];
for (const b of buildingDesc) {
  const n = cleanName(b.name);
  if (!n) continue;
  const cr = recipeByBuilding[b.id];
  let recipe = null;
  if (cr) {
    let mats = [];
    for (const s of cr.consumed_item_stacks || []) mats.push(mat(s));
    for (const s of cr.consumed_cargo_stacks || []) mats.push(mat(s));
    mats = rewriteMats(mats); // expand packages -> base units
    const lvl = (cr.level_requirements || [])[0] || {};
    recipe = {
      sk: lvl.skill_id || 0,
      lv: lvl.level || 0,
      act: cr.actions_required || 0,
      mats,
    };
  }
  // Only keep buildings that are actually constructable (have a recipe) to cut noise.
  if (!recipe || !recipe.mats.length) continue;

  // Derive a category from the building's first function type if present.
  const fn = (b.functions || [])[0] || {};
  buildings.push({
    id: b.id,
    n,
    desc: cleanName(b.description),
    ic: b.icon_asset_name || "",
    ft: fn.function_type || 0,
    recipe,
  });
}

// ---- foods: stats + buffs, for the Cooking reference tab -------------------
const buffById = new Map(buffDesc.map((b) => [b.id, b]));
const STAT_LABELS = {
  PassiveHealthRegenRate: "Health regen",
  PassiveStaminaRegenRate: "Stamina regen",
  CraftingSpeed: "Crafting speed",
  GatheringSpeed: "Gathering speed",
  CooldownMultiplier: "Cooldown",
  MovementSpeed: "Movement speed",
  MaxHealth: "Max health",
  MaxStamina: "Max stamina",
  DamageMultiplier: "Damage",
  ExperienceMultiplier: "Experience",
};
const statLabel = (id) => STAT_LABELS[id] || String(id).replace(/([a-z0-9])([A-Z])/g, "$1 $2");

const foods = [];
for (const f of foodDesc) {
  const it = itemDescById.get(f.item_id);
  const n = cleanName(it?.name);
  if (!n || (it.tag || "").toUpperCase().includes("DEVELOPER")) continue;
  const buffs = [];
  for (const bd of f.buffs || []) {
    const b = buffById.get(bd.buff_id);
    if (!b) continue;
    buffs.push({
      d: cleanName(b.description) || `Buff ${bd.buff_id}`,
      ben: b.beneficial !== false,
      dur: bd.duration || b.duration || 0,
      stats: (b.stats || []).map((s) => [statLabel(s.id), s.value, !!s.is_pct]),
    });
  }
  foods.push({
    id: f.item_id,
    n,
    t: it.tier,
    tag: it.tag || "",
    r: it.rarity || "",
    ic: it.icon_asset_name || "",
    hp: Math.round(f.hp || 0),
    st: Math.round(f.stamina || 0),
    hg: Math.round(f.hunger || 0),
    tp: Math.round(f.teleportation_energy || 0),
    combat: !!f.consumable_while_in_combat,
    buffs,
  });
}
foods.sort((a, b) => a.t - b.t || a.n.localeCompare(b.n));

// ---- RNG drop rates ---------------------------------------------------------
// Some items only come from random drops: a probabilistic item_list (e.g. a
// bait or lootable gives item X with chance p) or an extraction/gather recipe
// whose output has a sub-1 probability. We surface these so the Approx Calc can
// look up "chance per action" instead of making the user guess.
// drops: { "<itemKey>": [{ chance (0-1), qty, source }] }  — RNG sources only.
const drops = {};
function addDrop(key, chance, qty, source) {
  if (!(key in items)) return; // only real, catalogued items
  if (!(chance > 0 && chance < 0.999)) return; // RNG only (skip guaranteed)
  (drops[key] ||= []).push({ chance: Math.round(chance * 1e4) / 1e4, qty: qty || 1, source });
}
// A list is often shared and named after one fish, but reached via several token
// items ("Greenhorn Dolo Products", …) — the thing you actually get and process.
// Attribute drop sources to those token names so you can find the fish you catch.
const listToTokens = new Map();
for (const it of itemDesc) {
  if (!it.item_list_id || / Experiment$/.test(it.name)) continue;
  if (!listToTokens.has(it.item_list_id)) listToTokens.set(it.item_list_id, []);
  listToTokens.get(it.item_list_id).push(it.name);
}
for (const L of itemListDesc) {
  const poss = L.possibilities || [];
  // Chance an item appears across the roll = sum of the probabilities of the
  // possibilities that contain it (probabilities outside 0..1 are data quirks
  // for guaranteed drops; treat >1 as guaranteed and skip).
  const agg = new Map();
  for (const p of poss) {
    const pr = p.probability > 0 && p.probability <= 1 ? p.probability : 0;
    if (!pr) continue;
    for (const it of p.items || []) {
      const key = `${it.item_type === "Cargo" ? "c" : "i"}${it.item_id}`;
      const cur = agg.get(key) || { chance: 0, qty: it.quantity || 1 };
      cur.chance += pr;
      agg.set(key, cur);
    }
  }
  const tokens = listToTokens.get(L.id) || [];
  const sources = tokens.length ? tokens : [L.name];
  for (const [key, v] of agg) for (const src of sources) addDrop(key, v.chance, v.qty, src);
}
for (const r of extractionRecipes) {
  for (const s of r.extracted_item_stacks || []) {
    const st = s.item_stack;
    if (!st) continue;
    const key = `${st.item_type === "Cargo" ? "c" : "i"}${st.item_id}`;
    addDrop(key, s.probability, st.quantity || 1, "Gathering");
  }
}
// Keep the strongest few sources per item.
// Dedupe by source (keep the highest chance for each), strongest first, keep many.
for (const k in drops) {
  const bySrc = new Map();
  for (const s of drops[k]) {
    const ex = bySrc.get(s.source);
    if (!ex || s.chance > ex.chance) bySrc.set(s.source, s);
  }
  drops[k] = [...bySrc.values()].sort((a, b) => b.chance - a.chance).slice(0, 40);
}

// ---- drop inverted recipes on gatherable resources --------------------------
// Natural resources you gather (sap, berries, flowers, sand, logs…) sometimes
// also have an alternate "farm it yourself" recipe that consumes much higher-
// tier inputs — e.g. Tree Sap (T-1) via 2x Peerless Fertilizer (T6), which drags
// a whole T6 farming chain (Peerless Berry!) into a T3 book plan. For a gatherable
// item we drop any recipe whose inputs out-tier the output, so it's treated as a
// gathered leaf, while keeping legitimate same/lower-tier chains (e.g. log<-trunk).
const gatherableIds = new Set();
for (const r of extractionRecipes) {
  for (const s of r.extracted_item_stacks || []) {
    const st = s.item_stack;
    if (st) gatherableIds.add(`${st.item_type === "Cargo" ? "c" : "i"}${st.item_id}`);
  }
}
let droppedInverted = 0;
for (const key of Object.keys(recipes)) {
  if (!gatherableIds.has(key)) continue;
  const ot = items[key]?.t ?? -1;
  const kept = recipes[key].filter((r) => {
    const maxIn = Math.max(-1, ...r.mats.map(([k, id]) => items[`${k}${id}`]?.t ?? -1));
    return maxIn <= ot;
  });
  droppedInverted += recipes[key].length - kept.length;
  if (kept.length) recipes[key] = kept;
  else delete recipes[key];
}

// ---- gathering nodes (for the swing/timer calculator) -----------------------
// Resource nodes with HP, tier, tag and respawn time, so you can pull a node's
// health and work out swings/time to break it.
const SKIP_NODE_TAG = /Dungeon|Obstacle|Building|Deployable|Portal/i;
const nodes = resourceDesc
  .filter((r) => r.max_health > 0 && r.name && !SKIP_NODE_TAG.test(r.tag || ""))
  .map((r) => ({
    n: r.name,
    t: r.tier ?? -1,
    tag: r.tag || "",
    hp: r.max_health,
    rs: r.scheduled_respawn_time || 0,
  }))
  .sort((a, b) => a.tag.localeCompare(b.tag) || a.t - b.t || a.n.localeCompare(b.n));

// Alias "X Package" cargo -> craftable "X" item. Done last, after the packaging
// strip has removed the package's own unpack recipe, so a packaged item resolves
// to its components instead of dead-ending as a leaf.
let pkgAliased = 0;
for (const [key, it] of Object.entries(items)) {
  if ((recipes[key] && recipes[key].length) || aliasMap[key]) continue;
  if (!(it.tag === "Package" || / Package$/.test(it.n))) continue;
  const base = it.n.replace(/ Package$/, "");
  const twin = craftableByName[base];
  if (twin && twin !== key) {
    aliasMap[key] = twin;
    pkgAliased++;
  }
}

// ---- passive processes (for the passive timers) ----------------------------
// Passive crafts (bricks firing, ingots smelting, …) complete over time without
// active input. Record the per-unit time so a timer can count a batch down.
// Some items have several passive recipes (e.g. a crop can be grown from seed OR
// upgraded from the lower tier, with different times). Prefer the grow-from-seed
// recipe (full process), else the longest, so a crop's time is the real one.
const passiveByKey = new Map();
for (const r of craftingRecipes) {
  if (!r.is_passive || !(r.time_requirement > 0)) continue;
  const o = (r.crafted_item_stacks || [])[0];
  if (!o) continue;
  const key = `i${o.item_id}`;
  const it = items[key];
  if (!it) continue;
  const fromSeed = (r.consumed_item_stacks || []).some((s) => / Seeds?$/i.test(items[`i${s.item_id}`]?.n || ""));
  const cand = { per: r.time_requirement, out: o.quantity || 1, fromSeed };
  const prev = passiveByKey.get(key);
  if (!prev) passiveByKey.set(key, cand);
  else if (cand.fromSeed && !prev.fromSeed) passiveByKey.set(key, cand);
  else if (cand.fromSeed === prev.fromSeed && cand.per > prev.per) passiveByKey.set(key, cand);
}
const passives = [...passiveByKey.entries()]
  .map(([key, v]) => ({ n: items[key].n, t: items[key].t ?? -1, per: v.per, out: v.out }))
  .sort((a, b) => a.n.localeCompare(b.n));

const out = {
  generatedAt: new Date().toISOString(),
  sourceCommit: sourceCommit(),
  foods,
  nodes,
  passives,
  skills,
  buildingTypes: buildingTypeName,
  items,
  buildings,
  recipes,
  // base/inventory id -> canonical craftable key, so a pulled inventory (which
  // reports base ids) can be matched to the keys the planner uses.
  aliasMap,
  // RNG drop rates for the Approx Calc.
  drops,
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out));

const bytes = fs.statSync(OUT).size;
console.log(`Wrote ${OUT}`);
console.log(
  `  items=${Object.keys(items).length}  buildings=${buildings.length}  ` +
    `recipe-outputs=${Object.keys(recipes).length} (${recipeCount} recipes)  ` +
    `raw-tagged=${taggedRaw}  aliased=${aliasCount}  ` +
    `size=${(bytes / 1024 / 1024).toFixed(2)}MB  source=${out.sourceCommit}`
);
