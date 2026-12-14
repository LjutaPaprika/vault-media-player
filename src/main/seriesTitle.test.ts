import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { seriesTitleFromFolder } from './seriesTitle'
import { readWatchOrder, resolveSeriesDir } from './watchOrder'

test('a dot that ends an abbreviation stays in the title', () => {
  assert.equal(seriesTitleFromFolder('Dr. Stone'), 'Dr. Stone')
  assert.equal(seriesTitleFromFolder('Mr. Robot (2015)'), 'Mr. Robot')
})

test('dots used as word separators still become spaces', () => {
  assert.equal(seriesTitleFromFolder('Show.Name'), 'Show Name')
  assert.equal(seriesTitleFromFolder('Dr.Stone'), 'Dr Stone')
  assert.equal(seriesTitleFromFolder('The.Show.Name.(2019).1080p'), 'The Show Name')
})

test('year, tags and spacing are cleaned as before', () => {
  assert.equal(seriesTitleFromFolder('Attack On Titan'), 'Attack On Titan')
  assert.equal(seriesTitleFromFolder('Odd Taxi (2021) [BD 1080p]'), 'Odd Taxi')
  assert.equal(seriesTitleFromFolder('[Group] Mob Psycho 100 [x265]'), 'Mob Psycho 100')
  assert.equal(seriesTitleFromFolder('K-ON!'), 'K-ON!')
})

test('the show page finds the folder and its watch order from the stored title', () => {
  const root = mkdtempSync(join(tmpdir(), 'vault-series-'))
  try {
    const anime = join(root, 'media', 'anime')
    for (const name of ['Dr. Stone', 'Show.Name (2020)']) {
      mkdirSync(join(anime, name), { recursive: true })
      writeFileSync(join(anime, name, 'watchorder.txt'), 'Season 1\nRyusui\nSeason 2\n')
    }
    assert.equal(resolveSeriesDir(root, seriesTitleFromFolder('Dr. Stone'), 'anime'), join(anime, 'Dr. Stone'))
    assert.equal(resolveSeriesDir(root, seriesTitleFromFolder('Show.Name (2020)'), 'anime'), join(anime, 'Show.Name (2020)'))
    assert.deepEqual(readWatchOrder(root, 'Dr. Stone', 'anime')?.sectionOrder, ['Season 1', 'Ryusui', 'Season 2'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
