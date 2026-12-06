// Record console authorizations that already happened in Jira into a project's state file.
// Usage: npx tsx src/record-authorization.ts <project> <KEY>[=<Story N>] ...
// The console does this itself after each authorization; this is for one made before it did.
import { recordAuthorizations } from './stories.js';

const [project, ...specs] = process.argv.slice(2);
if (!project || !specs.length) {
  console.error('Usage: npx tsx src/record-authorization.ts <project> <KEY>[=<Story N>] ...');
  process.exit(1);
}
const moved = specs.map((s) => {
  const [key, label] = s.split('=');
  return { key, label: label ?? null };
});
await recordAuthorizations(project, moved);
console.log(`OK - recorded ${moved.map((m) => m.key).join(', ')} as authorized in ${project}'s state file`);
