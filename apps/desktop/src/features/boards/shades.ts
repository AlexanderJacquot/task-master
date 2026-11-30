import type { Member } from "../../lib/types";

const SHADES = [
  "#e11d48",
  "#2563eb",
  "#047857",
  "#b45309",
  "#7c3aed",
  "#0e7490",
  "#c026d3",
  "#4d7c0f",
] as const;

/** A member's colour, the same on every device: by when they joined the team. */
export function memberShade(members: Record<string, Member>, id: string): string {
  const own = members[id]?.color;
  if (own && /^#[0-9a-f]{6}$/i.test(own)) return own;
  // Ids are ordered by time.
  const at = Object.keys(members).sort().indexOf(id);
  return SHADES[Math.max(0, at) % SHADES.length] as string;
}
