import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

// Total includes lazy chunks, except the PDF reader. It loads only when someone picks a PDF to upload,
// so it has its own limit. Initial-route JS tracks only the entry script imported by index.html.
const distRoot = fileURLToPath(new URL('../dist/', import.meta.url))
const root = join(distRoot, 'assets')
const maxKiB = 400
const maxInitialJsKiB = 115
const maxPdfKiB = 480
// Vite's name for the chunk: pdfjs, a dash and an eight-character hash, directly in assets.
const pdfChunk = /^pdfjs-[\w-]{8}\.js$/

function* assets(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* assets(path)
    else if (entry.isFile() && /\.(?:m?js|css)$/.test(entry.name)) yield path
  }
}

const files = [...assets(root)]
if (!files.some(file => /\.m?js$/.test(file))) {
  throw new Error('Missing browser JavaScript. Run the production build first.')
}
let total = 0
let pdfBytes = 0
const sizeByFile = new Map()
const sizes = files.map(file => {
  const bytes = gzipSync(readFileSync(file), { level: 9 }).length
  const rel = relative(root, file)
  if (pdfChunk.test(rel)) pdfBytes += bytes
  else total += bytes
  sizeByFile.set(rel, bytes)
  return { file: rel, bytes }
})

const pdfFiles = sizes.filter(({ file }) => pdfChunk.test(file)).map(({ file }) => file)

const html = readFileSync(join(distRoot, 'index.html'), 'utf8')
const entryMatches = [...html.matchAll(/(?:src|href)="\/assets\/([^"]+\.(?:m?js))"/g)].map(m => m[1])
const uniqueEntries = [...new Set(entryMatches)]
const initialJsBytes = uniqueEntries.reduce((sum, name) => sum + (sizeByFile.get(name) ?? 0), 0)

console.log(`${files.length - pdfFiles.length} assets, ${total} bytes gzipped, limit ${maxKiB} KiB`)
console.log(`initial JS (${uniqueEntries.join(', ')}): ${initialJsBytes} bytes gzipped, limit ${maxInitialJsKiB} KiB`)
console.log(`PDF reader (${pdfFiles.join(', ') || 'none'}): ${pdfBytes} bytes gzipped, limit ${maxPdfKiB} KiB`)
if (total > maxKiB * 1024) {
  console.error('Browser asset budget exceeded. Inspect the largest chunks before changing the limit.')
  console.table(sizes.filter(({ file }) => !pdfFiles.includes(file)).sort((a, b) => b.bytes - a.bytes).slice(0, 5))
  process.exitCode = 1
}
if (initialJsBytes > maxInitialJsKiB * 1024) {
  console.error('Initial-route JS budget exceeded.')
  process.exitCode = 1
}
if (pdfFiles.length > 1) {
  console.error('More than one file matches the PDF reader name. Only one chunk may use its limit.')
  process.exitCode = 1
}
if (pdfBytes > maxPdfKiB * 1024) {
  console.error('PDF reader budget exceeded.')
  process.exitCode = 1
}
if (/\/assets\/pdfjs-/.test(html)) {
  console.error('index.html loads the PDF reader. Keep it behind a dynamic import.')
  process.exitCode = 1
}
