import { readFileSync, readdirSync } from 'node:fs'
import { createEngine } from '../src/local/engine'
export const engine = () =>
  createEngine(readdirSync('migrations').filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(`migrations/${f}`, 'utf8')))
export const ALL_DAY = [1, 2, 3, 4, 5, 6, 7].map((dow) => ({ dow, starts: '00:00', ends: '00:00' }))
export function rng(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
