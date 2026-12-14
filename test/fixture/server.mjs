// Minimal fixture server for the vertical-slice run: one page + one JSON API.
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const port = Number(process.env.PORT || 4517)
const page = readFileSync(join(here, 'page.html'), 'utf8')
const items = [{ id: 1, name: '商品A' }, { id: 2, name: '商品B' }, { id: 3, name: '商品C' }]

const server = createServer((req, res) => {
  if (req.url === '/page.html' || req.url === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(page)
    return
  }
  if (req.url === '/api/items') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(items))
    return
  }
  res.writeHead(404, { 'content-type': 'text/plain' })
  res.end('not found')
})

server.listen(port, '127.0.0.1', () => {
  console.log(`fixture ready http://127.0.0.1:${port}/page.html`)
})
