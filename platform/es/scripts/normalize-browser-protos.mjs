import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const issueReports = args.includes('--issue-reports');
const target = args.find((arg) => arg !== '--issue-reports');
const generatedRoot = '../packages/browser/src/generated/';
const root =
  target ??
  fileURLToPath(
    new URL(
      issueReports ? `${generatedRoot}issue-report/` : generatedRoot,
      import.meta.url,
    ),
  );
const sdkRoot = fileURLToPath(new URL('../../../', import.meta.url));
const files = [];

function normalize(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      normalize(path);
    } else if (entry.name.endsWith(issueReports ? '.ts' : '_pb.ts')) {
      const generated = readFileSync(path, 'utf8');
      const normalized = issueReports
        ? generated.replace(/[ \t]+$/gm, '')
        : generated;
      writeFileSync(path, `${normalized.trimEnd()}\n`);
      files.push(relative(sdkRoot, path));
    }
  }
}

normalize(root);
if (files.length > 0) {
  execFileSync('python3', ['ci/license_header.py', ...files], {
    cwd: sdkRoot,
    stdio: 'inherit',
  });
}
