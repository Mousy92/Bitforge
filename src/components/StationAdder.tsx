import type { GameData } from "../data";
import type { Target } from "../model";

// Tier -> name adjective used by BitCraft buildings/items.
const ADJ: Record<number, string> = {
  1: "Rough",
  2: "Simple",
  3: "Sturdy",
  4: "Fine",
  5: "Exquisite",
  6: "Peerless",
  7: "Ornate",
  8: "Pristine",
  9: "Magnificent",
  10: "Flawless",
};
const STATION_RE = /Station|Loom|Kiln|Smelter|Oven|Tanning|Workbench|Forge|Press|Wheel|Research Desk|Altar/i;

export function stationsForTier(data: GameData, tier: number): Target[] {
  const adj = ADJ[tier];
  if (!adj) return [];
  return data.buildings
    .filter((b) => b.n.startsWith(adj + " ") && STATION_RE.test(b.n))
    .sort((a, b) => a.n.localeCompare(b.n))
    .map((b) => ({ t: "b", id: b.id, q: 1 }) as Target);
}

// "Add a tier's stations": drops one of each crafting station for a tier into
// the current list (skipping any already on it). Replaces the old Upgrade Planner tab.
export function StationAdder({ data, onAdd }: { data: GameData; onAdd: (targets: Target[]) => void }) {
  return (
    <label className="station-adder">
      <select
        value=""
        onChange={(e) => {
          const t = Number(e.target.value);
          if (t) onAdd(stationsForTier(data, t));
        }}
      >
        <option value="">+ Add a tier's stations…</option>
        {Object.entries(ADJ).map(([t, adj]) => (
          <option key={t} value={t}>
            T{t} · {adj} stations ({stationsForTier(data, Number(t)).length})
          </option>
        ))}
      </select>
    </label>
  );
}
