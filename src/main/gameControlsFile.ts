// Reads a PC game's controls from its game.json (main/gameControls.ts says what's in it).

import { readFileSync } from 'fs'
import { join } from 'path'
import { pcGameDir } from './gameRequirements'
import { parseGameControls, type GameControls } from './gameControls'

export function readGameControls(exePath: string): GameControls | null {
  const dir = pcGameDir(exePath)
  if (!dir) return null
  try { return parseGameControls(JSON.parse(readFileSync(join(dir, 'game.json'), 'utf-8'))) } catch { return null }
}
