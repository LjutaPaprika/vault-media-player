// Builds Vault Pad (native/vault-pad), the controller helper, into resources/<platform>/vault-pad/, which the
// packaged app carries (electron-builder extraResources). SDL3 is downloaded at a pinned version and checked
// against its published SHA-256 before use; the download is cached in node_modules/.cache/vault-pad.
//
//   node scripts/build-vault-pad.mjs
//
// Windows: needs the Visual Studio Build Tools (C++). macOS: needs the Xcode command line tools; builds one
// universal binary (arm64 + x86_64) into both resources/mac-arm64 and resources/mac-x64.

import { createHash } from 'crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { execFileSync } from 'child_process'

const SDL_VERSION = '3.4.20'
const ASSETS = {
  win32: { file: `SDL3-devel-${SDL_VERSION}-VC.zip`, sha256: '1ec3009655ee37b1f73e52b3b120acc5afd8abaf9532f3303b1bf1dfe91b5969' },
  darwin: { file: `SDL3-${SDL_VERSION}.dmg`, sha256: '36b7e4cefcf7d55d227b3df5e686f8f33ab34193173a976445d1b57c80009e44' }
}

const root = new URL('..', import.meta.url).pathname.replace(/^\/([a-z]:)/i, '$1')
const src = join(root, 'native', 'vault-pad', 'vault-pad.c')
const cache = join(root, 'node_modules', '.cache', 'vault-pad')
mkdirSync(cache, { recursive: true })

async function fetchSdl(asset) {
  const path = join(cache, asset.file)
  if (!existsSync(path)) {
    const url = `https://github.com/libsdl-org/SDL/releases/download/release-${SDL_VERSION}/${asset.file}`
    console.log(`downloading ${url}`)
    const res = await fetch(url)
    if (!res.ok) throw new Error(`download failed: ${res.status} ${res.statusText}`)
    writeFileSync(path, Buffer.from(await res.arrayBuffer()))
  }
  const sum = createHash('sha256').update(readFileSync(path)).digest('hex')
  if (sum !== asset.sha256) {
    rmSync(path)
    throw new Error(`${asset.file}: SHA-256 ${sum} does not match the pinned ${asset.sha256}; deleted it`)
  }
  return path
}

function findVcvars() {
  const vswhere = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
  const install = execFileSync(vswhere, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'], { encoding: 'utf8' }).trim()
  const vcvars = join(install, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat')
  if (!install || !existsSync(vcvars)) throw new Error('Visual Studio Build Tools with the C++ workload are needed')
  return vcvars
}

async function buildWindows() {
  const zip = await fetchSdl(ASSETS.win32)
  const sdlDir = join(cache, `SDL3-${SDL_VERSION}`)
  if (!existsSync(sdlDir)) execFileSync('tar', ['-xf', zip, '-C', cache], { stdio: 'inherit' })
  const out = join(root, 'resources', 'win-x64', 'vault-pad')
  const obj = join(cache, 'obj')
  mkdirSync(out, { recursive: true })
  mkdirSync(obj, { recursive: true })
  const cmd = [
    `call "${findVcvars()}" >nul`,
    `cl /nologo /O2 /W4 /WX /MT /utf-8 "${src}" /Fo"${obj}\\\\" /I"${join(sdlDir, 'include')}"` +
      ` /link /LIBPATH:"${join(sdlDir, 'lib', 'x64')}" SDL3.lib /SUBSYSTEM:CONSOLE /OUT:"${join(out, 'vault-pad.exe')}"`
  ].join(' && ')
  execFileSync('cmd.exe', ['/d', '/s', '/c', `"${cmd}"`], { stdio: 'inherit', windowsVerbatimArguments: true })
  cpSync(join(sdlDir, 'lib', 'x64', 'SDL3.dll'), join(out, 'SDL3.dll'))
  cpSync(join(sdlDir, 'LICENSE.txt'), join(out, 'SDL3-LICENSE.txt'))
  console.log(`built ${out}`)
}

async function buildMac() {
  const dmg = await fetchSdl(ASSETS.darwin)
  const mount = join(cache, 'mnt')
  mkdirSync(mount, { recursive: true })
  execFileSync('hdiutil', ['attach', dmg, '-nobrowse', '-readonly', '-mountpoint', mount], { stdio: 'inherit' })
  try {
    const fw = join(mount, 'SDL3.xcframework', 'macos-arm64_x86_64')
    for (const arch of ['mac-arm64', 'mac-x64']) {
      const out = join(root, 'resources', arch, 'vault-pad')
      mkdirSync(out, { recursive: true })
      cpSync(join(fw, 'SDL3.framework'), join(out, 'SDL3.framework'), { recursive: true, verbatimSymlinks: true })
      execFileSync('clang', ['-O2', '-Wall', '-Werror', '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=11.0',
        src, '-F', fw, '-framework', 'SDL3', '-Wl,-rpath,@executable_path', '-o', join(out, 'vault-pad')], { stdio: 'inherit' })
      console.log(`built ${out}`)
    }
  } finally {
    execFileSync('hdiutil', ['detach', mount], { stdio: 'inherit' })
  }
}

if (process.platform === 'win32') await buildWindows()
else if (process.platform === 'darwin') await buildMac()
else throw new Error(`Vault Pad has no build for ${process.platform} yet`)
