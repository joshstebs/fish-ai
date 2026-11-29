import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const skillPath = 'agensi/great-lakes-trip-planner/SKILL.md';

test('Agensi skill has required discoverable frontmatter and safe boundaries', async () => {
  const skill = await readFile(skillPath, 'utf8');
  const frontmatter = skill.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  assert.ok(frontmatter, 'SKILL.md must begin with YAML frontmatter');
  assert.match(frontmatter[1], /^name: great-lakes-fishing-trip-planner$/m);
  assert.match(frontmatter[1], /^description: .{30,}$/m);
  assert.match(frontmatter[1], /^version: 1\.0\.0$/m);
  assert.match(frontmatter[1], /^summary: .{30,}$/m);
  assert.match(skill, /^## Boundaries$/m);
  assert.match(skill, /^## Workflow$/m);
  assert.match(skill, /never invents live weather, regulations or access permission/i);
  assert.doesNotMatch(skill, /https?:\/\//i, 'skill should not send marketplace buyers to an external site');
  assert.doesNotMatch(skill, /process\.env|API[_ -]?KEY\s*=/i, 'skill must not require secrets');
});

test('Agensi buyer-facing listing draft has no external links', async () => {
  const listing = await readFile('agensi/listing-draft.md', 'utf8');
  assert.match(listing, /^## Name/m);
  assert.match(listing, /Proposed price[\s\S]*?\$5/);
  assert.doesNotMatch(listing, /https?:\/\//i);
});
