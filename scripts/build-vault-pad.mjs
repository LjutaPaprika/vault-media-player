// Builds Vault Pad into resources/<platform>/vault-pad/, which the packaged app carries (electron-builder
// extraResources):
// - the controller helper (native/vault-pad), with SDL3's library beside it;
// - on Windows, vault-xinput.dll (native/vault-xinput): the XInput library placed in a game's or emulator's
//   folder, with SDL built from source and linked in, so it is one self-contained file.
// SDL3 is downloaded at a pinned version and checked against its published SHA-256 before use; downloads and
// the SDL build are cached in node_modules/.cache/vault-pad.
//
//   node scripts/build-vault-pad.mjs
//
// Windows: needs the Visual Studio Build Tools (C++; they include CMake and Ninja). macOS: needs the Xcode
// command line tools; builds one universal helper (arm64 + x86_64) into both resources/mac-arm64 and mac-x64.

import { createHash } from 'crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { execFileSync } from 'child_process'

const SDL_VERSION = '3.4.20'
const ASSETS = {
  win32: { file: `SDL3-devel-${SDL_VERSION}-VC.zip`, sha256: '1ec3009655ee37b1f73e52b3b120acc5afd8abaf9532f3303b1bf1dfe91b5969' },
  darwin: { file: `SDL3-${SDL_VERSION}.dmg`, sha256: '36b7e4cefcf7d55d227b3df5e686f8f33ab34193173a976445d1b57c80009e44' },
  // the source, for the static build linked into vault-xinput.dll
  source: { file: `SDL3-${SDL_VERSION}.zip`, sha256: '9850235fa6c9e99631dbe6f30dd620e4fba2e9c879b551a8c479e505e9e3f617' }
}

const root = new URL('..', import.meta.url).pathname.replace(/^\/([a-z]:)/i, '$1')
const src = join(root, 'native', 'vault-pad', 'vault-pad.c')
const testSrc = join(root, 'native', 'vault-pad', 'trackpad_test.c')
const remapTestSrc = join(root, 'native', 'vault-xinput', 'remap_test.c')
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

function findVs() {
  const vswhere = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
  const install = execFileSync(vswhere, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'], { encoding: 'utf8' }).trim()
  const vcvars = join(install, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat')
  if (!install || !existsSync(vcvars)) throw new Error('Visual Studio Build Tools with the C++ workload are needed')
  const cmakeDir = join(install, 'Common7', 'IDE', 'CommonExtensions', 'Microsoft', 'CMake')
  return { vcvars, cmake: join(cmakeDir, 'CMake', 'bin'), ninja: join(cmakeDir, 'Ninja') }
}

/** Runs commands in a shell set up for MSVC, with CMake and Ninja on the PATH. */
function msvc(commands) {
  const vs = findVs()
  // CMake and Ninja go on the PATH through the environment: a `set PATH=...%PATH%` in the same command line
  // would be expanded before vcvars runs, and undo it
  const env = { ...process.env, PATH: `${vs.cmake};${vs.ninja};${process.env.PATH ?? ''}` }
  const cmd = [`call "${vs.vcvars}" >nul`, ...commands].join(' && ')
  execFileSync('cmd.exe', ['/d', '/s', '/c', `"${cmd}"`], { stdio: 'inherit', windowsVerbatimArguments: true, env })
}

/** SDL from source as a static library: controllers only (no audio, video, rendering...), static C runtime. */
async function buildStaticSdl() {
  const zip = await fetchSdl(ASSETS.source)
  const srcRoot = join(cache, 'src')
  const srcDir = join(srcRoot, `SDL3-${SDL_VERSION}`)
  if (!existsSync(srcDir)) { mkdirSync(srcRoot, { recursive: true }); execFileSync('tar', ['-xf', zip, '-C', srcRoot], { stdio: 'inherit' }) }
  const build = join(cache, 'sdl-static')
  if (!existsSync(join(build, 'SDL3-static.lib'))) {
    const off = ['AUDIO', 'VIDEO', 'GPU', 'RENDER', 'CAMERA', 'HAPTIC', 'POWER', 'DIALOG', 'TRAY'].map((o) => `-DSDL_${o}=OFF`).join(' ')
    msvc([
      `cmake -S "${srcDir}" -B "${build}" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded` +
        ` -DSDL_SHARED=OFF -DSDL_STATIC=ON -DSDL_TESTS=OFF -DSDL_EXAMPLES=OFF -DSDL_INSTALL=OFF ${off} -DSDL_JOYSTICK=ON -DSDL_HIDAPI=ON -DSDL_SENSOR=ON`,
      `cmake --build "${build}"`
    ])
  }
  return { include: join(srcDir, 'include'), build }
}

/** vault-xinput.dll: one self-contained file (SDL and the C runtime linked in) for game folders. */
async function buildXinput(out) {
  const sdl = await buildStaticSdl()
  const dir = join(root, 'native', 'vault-xinput')
  const obj = join(cache, 'xinput-obj')
  mkdirSync(obj, { recursive: true })
  const libs = 'user32.lib gdi32.lib winmm.lib imm32.lib ole32.lib oleaut32.lib version.lib uuid.lib advapi32.lib setupapi.lib shell32.lib cfgmgr32.lib hid.lib'
  msvc([
    `rc /nologo /fo "${join(obj, 'vault-xinput.res')}" "${join(dir, 'vault-xinput.rc')}"`,
    `cl /nologo /O2 /W4 /WX /MT /utf-8 /LD "${join(dir, 'vault-xinput.c')}" /Fo"${obj}\\\\" /I"${sdl.include}" /I"${join(sdl.build, 'include')}" /I"${join(sdl.build, 'include-revision')}"` +
      ` /link /DEF:"${join(dir, 'vault-xinput.def')}" "${join(obj, 'vault-xinput.res')}" /LIBPATH:"${sdl.build}" SDL3-static.lib ${libs}` +
      ` /OPT:REF /OPT:ICF /IMPLIB:"${join(obj, 'vault-xinput.lib')}" /OUT:"${join(out, 'vault-xinput.dll')}"`
  ])
}

async function buildWindows() {
  const zip = await fetchSdl(ASSETS.win32)
  const sdlDir = join(cache, `SDL3-${SDL_VERSION}`)
  if (!existsSync(sdlDir)) execFileSync('tar', ['-xf', zip, '-C', cache], { stdio: 'inherit' })
  const out = join(root, 'resources', 'win-x64', 'vault-pad')
  const obj = join(cache, 'obj')
  mkdirSync(out, { recursive: true })
  mkdirSync(obj, { recursive: true })
  // the trackpad math's and the remap's checks run first; a failure stops the build
  msvc([
    `cl /nologo /O2 /W4 /WX /MT /utf-8 "${testSrc}" /Fo"${obj}\\\\" /Fe"${join(obj, 'trackpad_test.exe')}"`,
    `"${join(obj, 'trackpad_test.exe')}"`,
    `cl /nologo /O2 /W4 /WX /MT /utf-8 "${remapTestSrc}" /Fo"${obj}\\\\" /Fe"${join(obj, 'remap_test.exe')}"`,
    `"${join(obj, 'remap_test.exe')}"`,
    `cl /nologo /O2 /W4 /WX /MT /utf-8 "${src}" /Fo"${obj}\\\\" /I"${join(sdlDir, 'include')}"` +
      ` /link /LIBPATH:"${join(sdlDir, 'lib', 'x64')}" SDL3.lib user32.lib /SUBSYSTEM:CONSOLE /OUT:"${join(out, 'vault-pad.exe')}"`
  ])
  cpSync(join(sdlDir, 'lib', 'x64', 'SDL3.dll'), join(out, 'SDL3.dll'))
  cpSync(join(sdlDir, 'LICENSE.txt'), join(out, 'SDL3-LICENSE.txt'))
  await buildXinput(out)
  console.log(`built ${out}`)
}

async function buildMac() {
  const dmg = await fetchSdl(ASSETS.darwin)
  const mount = join(cache, 'mnt')
  mkdirSync(mount, { recursive: true })
  execFileSync('hdiutil', ['attach', dmg, '-nobrowse', '-readonly', '-mountpoint', mount], { stdio: 'inherit' })
  try {
    const fw = join(mount, 'SDL3.xcframework', 'macos-arm64_x86_64')
    const test = join(cache, 'trackpad_test')
    execFileSync('clang', ['-O2', '-Wall', '-Werror', testSrc, '-o', test], { stdio: 'inherit' })
    execFileSync(test, [], { stdio: 'inherit' })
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
