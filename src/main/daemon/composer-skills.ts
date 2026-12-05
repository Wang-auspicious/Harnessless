import {open, readdir, readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';

interface SlashSkill {
  cmd: string;
  name: string;
  description: string;
  plugin?: string;
}

async function skillHeader(file: string) {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(8192);
    const {bytesRead} = await handle.read(buffer, 0, buffer.length, 0);
    return (
      /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(
        buffer.toString('utf8', 0, bytesRead),
      )?.[1] ?? ''
    );
  } finally {
    await handle.close();
  }
}

async function scanSkills(
  directory: string,
  plugin?: string,
): Promise<SlashSkill[]> {
  const folders = await readdir(directory, {withFileTypes: true}).catch(
    () => [],
  );
  const entries = await Promise.all(
    folders
      .filter(
        folder =>
          !folder.name.startsWith('.') &&
          !folder.name.startsWith('_') &&
          (folder.isDirectory() || folder.isSymbolicLink()),
      )
      .map(async folder => {
        const header = await skillHeader(
          join(directory, folder.name, 'SKILL.md'),
        ).catch(() => '');
        if (!header || /^user-invocable:\s*false\s*$/m.test(header)) return [];
        const name = folder.name;
        const rawDescription =
          /^description:\s*([^\r\n]*(?:\r?\n[ \t]+[^\r\n]*)*)/m
            .exec(header)?.[1]
            ?.trim()
            .replace(/^[|>][-+]?\s*/, '')
            .replace(/\s+/g, ' ') ?? '';
        let description = rawDescription.replace(/^["']|["']$/g, '');
        if (rawDescription.startsWith('"')) {
          try {
            description = JSON.parse(rawDescription) as string;
          } catch {
            /* Unquoted YAML escapes. */
          }
        }
        return [
          {
            name,
            cmd: '/' + (plugin ? plugin + ':' : '') + name,
            description,
            plugin,
          },
        ];
      }),
  );
  return entries.flat();
}

/** Expose only command names and descriptions from the local skill registries. */
export async function composerSkills(home = homedir()) {
  const claude = join(home, '.claude');
  const manifest = await readFile(
    join(claude, 'plugins', 'installed_plugins.json'),
    'utf8',
  )
    .then(
      source =>
        JSON.parse(source).plugins as Record<
          string,
          {installPath?: string; scope?: string}[]
        >,
    )
    .catch(() => ({}));
  const sources = [
    scanSkills(join(claude, 'skills')),
    scanSkills(join(home, '.agents', 'skills')),
    scanSkills(join(home, '.codex', 'skills')),
  ];
  for (const [id, installs] of Object.entries(manifest ?? {})) {
    if (!Array.isArray(installs)) continue;
    const install = installs.find(
      item =>
        item.scope !== 'project' &&
        item.scope !== 'local' &&
        typeof item.installPath === 'string',
    );
    if (install?.installPath)
      sources.push(
        scanSkills(join(install.installPath, 'skills'), id.split('@')[0]),
      );
  }
  const skills = new Map<string, SlashSkill>();
  for (const entry of (await Promise.all(sources)).flat())
    if (!skills.has(entry.cmd)) skills.set(entry.cmd, entry);
  return [...skills.values()].sort((a, b) => a.cmd.localeCompare(b.cmd));
}
