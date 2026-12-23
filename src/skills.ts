import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface SkillDefinition {
  slug: string;
  name: string;
  promptName: string;
  title: string;
  description: string;
  body: string;
}

function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) {
    return { meta: {}, body: raw.trim() };
  }
  const meta: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const kv = trimmed.match(/^([A-Za-z0-9_-]+):\s*(.+)$/);
    if (kv) {
      let val = kv[2].trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      meta[kv[1]] = val;
    }
  }
  return { meta, body: match[2].trim() };
}

export function defaultSkillsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "..", "skills");
}

export async function loadSkills(skillsDir = defaultSkillsDir()): Promise<SkillDefinition[]> {
  let entries;
  try {
    entries = await readdir(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const skills: SkillDefinition[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillPath = join(skillsDir, entry.name, "SKILL.md");
    try {
      const raw = await readFile(skillPath, "utf8");
      const { meta, body } = parseFrontmatter(raw);
      const name = meta.name || entry.name;
      const promptName = meta["mcp-prompt"] || name.replace(/-/g, "_");
      const title = meta.title || name;
      const description = meta.description || title;
      skills.push({
        slug: entry.name,
        name,
        promptName,
        title,
        description,
        body,
      });
    } catch {
      // Skip directories without SKILL.md
    }
  }

  return skills.sort((a, b) => a.slug.localeCompare(b.slug));
}
