// Where each game's controller map lives (main/controllerMap.ts): data/controller-maps.json on the drive, one map
// per launched file (a PC game's program, or an emulator game's ROM), keyed by its path on the drive, so maps
// follow the drive to any PC and any drive letter.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { isAbsolute, relative } from 'path'
import { cleanMap, mapEnvText, type ControllerMap } from './controllerMap'

/** The file's name in Vault's data folder (getDataPath) */
export const CONTROLLER_MAPS_FILE = 'controller-maps.json'

interface Store { version: 1; maps: Record<string, ControllerMap> }

/** A launched file's key: its path on the drive, forward slashes, lower case (the drive's file system ignores case). */
export function mapKey(driveRoot: string, filePath: string): string {
  const rel = relative(driveRoot, filePath)
  const onDrive = rel && !rel.startsWith('..') && !isAbsolute(rel)
  return (onDrive ? rel : filePath).replace(/\\/g, '/').toLowerCase()
}

function load(path: string): Store {
  try {
    if (!existsSync(path)) return { version: 1, maps: {} }
    const raw = JSON.parse(readFileSync(path, 'utf-8')) as { maps?: Record<string, unknown> }
    const maps: Record<string, ControllerMap> = {}
    for (const [k, v] of Object.entries(raw.maps ?? {})) {
      const m = cleanMap(v)
      if (Object.keys(m).length) maps[k] = m
    }
    return { version: 1, maps }
  } catch (e) {
    console.error('[controls] could not read', path, (e as Error).message)
    return { version: 1, maps: {} }
  }
}

export function getMap(driveRoot: string, filePath: string, path: string): ControllerMap {
  return load(path).maps[mapKey(driveRoot, filePath)] ?? {}
}

/** Saves a game's map (cleaned; an empty map removes the entry). Written to a temporary name first, then swapped in. */
export function setMap(driveRoot: string, filePath: string, map: unknown, path: string): ControllerMap {
  const store = load(path)
  const key = mapKey(driveRoot, filePath)
  const clean = cleanMap(map)
  if (Object.keys(clean).length) store.maps[key] = clean
  else delete store.maps[key]
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf-8')
  renameSync(tmp, path)
  return clean
}

/** The environment a launch needs for the game's map: VAULT_PAD_MAP, or nothing when the map changes nothing. */
export function controllerMapEnv(driveRoot: string, filePath: string, path: string): Record<string, string> {
  try {
    const text = mapEnvText(getMap(driveRoot, filePath, path))
    return text ? { VAULT_PAD_MAP: text } : {}
  } catch {
    return {}   // never block a launch
  }
}
