'use strict'
// Безопасные запросы к чужим сайтам: не пускаем во внутреннюю сеть облака (адрес метаданных и т.п.)
const dns = require('node:dns').promises
const net = require('node:net')

function isPrivate(ip){
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number)
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224
  }
  const s = ip.toLowerCase()
  if (s.startsWith('::ffff:')) return isPrivate(s.slice(7))
  return s === '::' || s === '::1' || s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe80') || s.startsWith('ff')
}

async function assertPublicHost(host){
  if (net.isIP(host)) { if (isPrivate(host)) throw new Error('PRIVATE_HOST'); return }
  const addrs = await dns.lookup(host, { all: true })
  if (!addrs.length || addrs.some(a => isPrivate(a.address))) throw new Error('PRIVATE_HOST')
}

// GET с ручными редиректами (до 5), проверкой каждого хоста, таймаутом и ограничением размера ответа
async function safeGet(url, { timeoutMs = 12000, maxBytes = 2_000_000, fetchImpl = fetch, check = assertPublicHost } = {}){
  const signal = AbortSignal.timeout(timeoutMs)
  let cur = url
  for (let i = 0; i < 6; i++) {
    const u = new URL(cur)
    if (!/^https?:$/.test(u.protocol)) throw new Error('BAD_PROTOCOL')
    await check(u.hostname)
    const resp = await fetchImpl(cur, { redirect: 'manual', signal, headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; RentgenBot/1.0; +https://pavelkostyukov.github.io/rentgen/)',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'ru-RU,ru;q=0.9'
    } })
    if (resp.status >= 300 && resp.status < 400 && resp.headers.get('location')) {
      cur = new URL(resp.headers.get('location'), cur).href
      continue
    }
    const text = await readLimited(resp, maxBytes)
    return { status: resp.status, url: cur, text, headers: resp.headers }
  }
  throw new Error('TOO_MANY_REDIRECTS')
}

async function readLimited(resp, maxBytes){
  if (!resp.body || !resp.body.getReader) return (await resp.text()).slice(0, maxBytes)
  const reader = resp.body.getReader()
  const chunks = []
  let size = 0
  while (size < maxBytes) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    size += value.length
  }
  try { reader.cancel() } catch (e) {}
  return Buffer.concat(chunks.map(c => Buffer.from(c))).toString('utf8').slice(0, maxBytes)
}

module.exports = { isPrivate, assertPublicHost, safeGet }
