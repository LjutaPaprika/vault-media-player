import { test } from 'node:test'
import assert from 'node:assert/strict'
import { seriesNeighbours } from './mangaSeries'

const at = (series: string, title: string, ext = 'cbz'): MediaItem => ({ title, filePath: `E:\\media\\manga\\${series}\\${title}.${ext}` } as MediaItem)

test('next/previous follow chapter order, not file-name order, and stay inside the series', () => {
  const s = [at('Berserk', 'Chapter 10'), at('Berserk', 'Chapter 9'), at('Berserk', 'Chapter 10.5 - Extra'), at('Berserk', 'Chapter 11'), at('Other', 'Chapter 10.7')]
  const n = seriesNeighbours(s, s[0])
  assert.equal(n.prev?.title, 'Chapter 9')
  assert.equal(n.next?.title, 'Chapter 10.5 - Extra')
  assert.equal(seriesNeighbours(s, s[2]).next?.title, 'Chapter 11')
})

test('the first and last entries have no neighbour on their outer side; formats can mix', () => {
  const s = [at('Vinland', 'Volume 1', 'epub'), at('Vinland', 'Volume 2', 'cbz'), at('Vinland', 'Volume 3', 'pdf')]
  assert.equal(seriesNeighbours(s, s[0]).prev, null)
  assert.equal(seriesNeighbours(s, s[0]).next?.title, 'Volume 2')
  assert.equal(seriesNeighbours(s, s[2]).next, null)
  assert.equal(seriesNeighbours(s, s[1]).next?.filePath.endsWith('.pdf'), true)
})

test('an entry that is not in the list has no neighbours', () => {
  assert.deepEqual(seriesNeighbours([at('A', 'Chapter 1')], at('B', 'Chapter 2')), { prev: null, next: null })
})
