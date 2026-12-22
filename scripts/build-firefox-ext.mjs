import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';

const root = process.cwd();
const srcDir = path.join(root, 'bei-extension');
const outDir = path.join(root, 'dist', 'bei-extension-firefox');
const zipPath = path.join(root, 'dist', 'mythicframe-bei-firefox.zip');

const CHROMIUM_ONLY_PERMISSIONS = new Set([
  'tabGroups',
  'debugger',
  'system.memory',
  'system.cpu'
]);

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

async function addDirToZip(zip, dir, base = '') {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    const relPath = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      await addDirToZip(zip, fullPath, relPath);
    } else {
      zip.file(relPath, fs.readFileSync(fullPath));
    }
  }
}

async function main() {
  if (fs.existsSync(outDir)) {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
  copyDir(srcDir, outDir);

  const manifestPath = path.join(outDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  manifest.background = { scripts: ['scripts/key_color.js', 'background.js'] };
  manifest.permissions = (manifest.permissions || []).filter(
    (p) => !CHROMIUM_ONLY_PERMISSIONS.has(p)
  );
  manifest.browser_specific_settings = {
    gecko: {
      id: 'mythicframe-bei@ouikio.dev',
      strict_min_version: '121.0'
    }
  };

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  const zip = new JSZip();
  await addDirToZip(zip, outDir);
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  fs.writeFileSync(zipPath, buf);

  console.log(`Firefox unpacked extension: ${outDir}`);
  console.log(`Firefox zip package: ${zipPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
