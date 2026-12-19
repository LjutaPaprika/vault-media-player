import { watchKey } from './watchlistKey'

/**
 * What a game's "finished" mark is stored under: a PC game's folder inside the
 * library ("games/pc/outer wilds"), so the mark stays when the program that
 * starts the game changes, or a ROM's own path. Built on watchKey, so it is the
 * same on any drive letter and on a Mac. null for a file outside the library.
 */
export function gameKey(root: string, filePath: string): string | null {
  const rel = watchKey(root, filePath)
  return rel?.match(/^games\/pc\/[^/]+(?=\/)/)?.[0] ?? rel
}
