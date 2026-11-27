import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const sourceFile = path.join(rootDir, 'macos-menubar', 'Sources', 'main.swift');
const appBundleDir = path.join(rootDir, 'dist', 'ModelsRemainingBar.app');
const contentsDir = path.join(appBundleDir, 'Contents');
const macosDir = path.join(contentsDir, 'MacOS');
const binaryPath = path.join(macosDir, 'ModelsRemainingBar');

const INFO_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>ModelsRemainingBar</string>
  <key>CFBundleIdentifier</key>
  <string>com.antigravity.models-remaining-bar</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Models Remaining</string>
  <key>CFBundleDisplayName</key>
  <string>Models Remaining</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;

async function buildMenubar() {
  if (process.platform !== 'darwin') {
    console.error('macOS Menu Bar app can only be built on macOS.');
    process.exit(1);
  }

  await fs.mkdir(macosDir, { recursive: true });
  await fs.writeFile(path.join(contentsDir, 'Info.plist'), INFO_PLIST, 'utf8');

  execFileSync(
    'swiftc',
    [
      '-O',
      '-parse-as-library',
      '-framework',
      'AppKit',
      '-framework',
      'CoreGraphics',
      '-framework',
      'SwiftUI',
      sourceFile,
      '-o',
      binaryPath,
    ],
    { stdio: 'inherit' }
  );

  const st = await fs.stat(binaryPath);
  console.log(
    `Built ${appBundleDir} (binary ${(st.size / 1024).toFixed(1)} KiB)`
  );
}

buildMenubar().catch((err) => {
  console.error(err);
  process.exit(1);
});
