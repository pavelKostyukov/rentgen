'use strict'
// Серверная часть бесплатной проверки «Рентгена» для Yandex Cloud Functions (Node.js 22).
// POST {url} → проверка Google с ключом + свои проверки страницы → { psi, extra }.
// О каждой проверке пишет владельцу в Telegram и в журнал функции.
const { normalizeTarget } = require('./lib/url')
const { runPsi } = require('./lib/psi')
const { extraChecks } = require('./lib/extra')
const { notify } = require('./lib/telegram')

const CACHE_MS = 10 * 60 * 1000
const cache = new Map() // живёт, пока жив экземпляр функции: повторная проверка того же адреса не тратит лимит Google

function corsHeaders(origin){
  const allowed = String(process.env.ALLOWED_ORIGINS || 'https://pavelkostyukov.github.io').split(',').map(s => s.trim()).filter(Boolean)
  const ok = allowed.includes('*') || allowed.includes(origin)
  return {
    'Access-Control-Allow-Origin': ok ? (allowed.includes('*') ? '*' : origin) : allowed[0],
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  }
}
const reply = (status, obj, origin) => ({
  statusCode: status,
  headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, corsHeaders(origin)),
  body: JSON.stringify(obj)
})

function parseBody(event){
  let b = event.body || ''
  if (event.isBase64Encoded) b = Buffer.from(b, 'base64').toString('utf8')
  try { return JSON.parse(b) } catch (e) { return {} }
}

function summary(target, psi, extra){
  const audits = psi.lighthouseResult.audits
  const lcp = audits['largest-contentful-paint'] && audits['largest-contentful-paint'].displayValue
  const bad = Object.entries(extra).filter(([, v]) => v.st === 'bad').map(([k]) => k)
  return '🔎 Проверка: ' + target.display + (lcp ? '\nГлавный экран: ' + lcp : '') + (bad.length ? '\nНет: ' + bad.join(', ') : '')
}

async function check(target, deps){
  const hit = cache.get(target.url)
  if (hit && Date.now() - hit.at < CACHE_MS) return Object.assign({ cached: true }, hit.data)
  const [psi, extra] = await Promise.all([
    runPsi(target.url, { key: process.env.PSI_KEY, fetchImpl: deps.fetchImpl }),
    deps.extraChecks(target).catch(() => ({}))
  ])
  const data = { psi, extra }
  cache.set(target.url, { at: Date.now(), data })
  if (cache.size > 200) cache.delete(cache.keys().next().value)
  return data
}

async function handler(event, context, deps = {}){
  deps = Object.assign({ fetchImpl: fetch, extraChecks, notify }, deps)
  const headers = event.headers || {}
  const origin = headers.Origin || headers.origin || ''
  const method = (event.httpMethod || 'GET').toUpperCase()
  if (method === 'OPTIONS') return { statusCode: 204, headers: corsHeaders(origin), body: '' }
  if (method !== 'POST') return reply(405, { error: { kind: 'method' } }, origin)

  const target = normalizeTarget(parseBody(event).url)
  if (!target) return reply(400, { error: { kind: 'bad_url' } }, origin)

  const started = Date.now()
  try {
    const data = await check(target, deps)
    console.log(JSON.stringify({ ev: 'check', host: target.host, ms: Date.now() - started, cached: !!data.cached }))
    if (!data.cached) await deps.notify(summary(target, data.psi, data.extra))
    return reply(200, { psi: data.psi, extra: data.extra }, origin)
  } catch (err) {
    const e = err && err.kind ? err : { kind: 'api', message: String(err && err.message || err) }
    console.log(JSON.stringify({ ev: 'check_error', host: target.host, kind: e.kind, status: e.status || 0 }))
    await deps.notify('⚠️ Проверка не удалась: ' + target.display + ' (' + e.kind + (e.status ? ' ' + e.status : '') + ')')
    return reply(200, { error: e }, origin)
  }
}

module.exports = { handler, _cache: cache }
