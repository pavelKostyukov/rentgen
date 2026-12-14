'use strict'
// Та же проверка адреса, что и на сайте: принимаем только обычные домены по http(s)
function normalizeTarget(raw){
  const typed = String(raw || '').trim()
  if (!typed || typed.length > 2000) return null
  const s = /^https?:\/\//i.test(typed) ? typed : 'https://' + typed
  let u
  try { u = new URL(s) } catch (e) { return null }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || (u.port && u.port !== '80' && u.port !== '443')) return null
  const host = u.hostname.toLowerCase()
  if (!/^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(host)) return null
  u.hash = ''
  const rest = typed.replace(/^https?:\/\//i, '').replace(/\/$/, '')
  const cut = rest.search(/[/?#]/)
  const display = cut === -1 ? rest.toLowerCase() : rest.slice(0, cut).toLowerCase() + rest.slice(cut)
  return { url: u.href, host, display: display.slice(0, 200) }
}
module.exports = { normalizeTarget }
