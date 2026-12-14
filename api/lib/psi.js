'use strict'
// Проверка через Google PageSpeed Insights. Ключ хранится только на сервере.
// Отдаём сайту урезанный ответ в том же формате, что у Google, чтобы отрисовка на сайте не менялась.
const KEEP_AUDITS = [
  'largest-contentful-paint', 'first-contentful-paint', 'total-blocking-time', 'cumulative-layout-shift',
  'image-delivery-insight', 'uses-optimized-images', 'modern-image-formats', 'uses-responsive-images',
  'viewport', 'viewport-insight', 'is-on-https', 'is-crawlable', 'robots-txt', 'document-title',
  'meta-description', 'canonical', 'image-alt', 'link-text', 'screenshot-thumbnails',
  'errors-in-console', 'font-size', 'redirects-http', 'network-requests'
]

function psiUrl(target, key){
  const u = new URL('https://www.googleapis.com/pagespeedonline/v5/runPagespeed')
  u.searchParams.set('url', target)
  u.searchParams.set('strategy', 'MOBILE')
  u.searchParams.set('locale', 'ru')
  ;['PERFORMANCE', 'SEO', 'ACCESSIBILITY', 'BEST_PRACTICES'].forEach(c => u.searchParams.append('category', c))
  if (key) u.searchParams.set('key', key)
  return u.toString()
}

async function runPsi(target, { key, timeoutMs = 85000, fetchImpl = fetch } = {}){
  let resp
  try { resp = await fetchImpl(psiUrl(target, key), { signal: AbortSignal.timeout(timeoutMs) }) }
  catch (e) { throw { kind: e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'timeout' : 'network' } }
  let data = null
  try { data = await resp.json() } catch (e) { data = null }
  if (!resp.ok) throw { kind: 'api', status: resp.status, message: (data && data.error && data.error.message || '').slice(0, 300) }
  const lr = data && data.lighthouseResult
  const rt = lr && lr.runtimeError
  if (rt && rt.code && rt.code !== 'NO_ERROR') throw { kind: 'api', status: 200, message: (rt.code + ' ' + (rt.message || '')).slice(0, 300) }
  if (!lr || !lr.audits) throw { kind: 'api', status: 200, message: '' }
  return slimPsi(data)
}

function slimPsi(data){
  const lr = data.lighthouseResult
  const audits = {}
  for (const id of KEEP_AUDITS) {
    const a = lr.audits[id]
    if (!a) continue
    const o = { score: a.score, scoreDisplayMode: a.scoreDisplayMode }
    if (a.displayValue != null) o.displayValue = a.displayValue
    if (typeof a.numericValue === 'number') o.numericValue = a.numericValue
    if (id === 'screenshot-thumbnails' && a.details && Array.isArray(a.details.items)) {
      o.details = { items: a.details.items.map(x => ({ timing: x.timing, data: x.data })) }
    }
    // Сайту нужны только адреса запросов: по ним видно Метрику и иностранные счётчики
    if (id === 'network-requests' && a.details && Array.isArray(a.details.items)) {
      o.details = { items: a.details.items.slice(0, 400).map(x => ({ url: String(x.url || '').slice(0, 300) })) }
    }
    audits[id] = o
  }
  const categories = {}
  for (const [k, v] of Object.entries(lr.categories || {})) categories[k] = { score: v && v.score }
  const le = data.loadingExperience || {}
  const lcp = le.metrics && le.metrics.LARGEST_CONTENTFUL_PAINT_MS
  return {
    loadingExperience: { overall_category: le.overall_category, metrics: lcp ? { LARGEST_CONTENTFUL_PAINT_MS: { percentile: lcp.percentile, category: lcp.category } } : {} },
    lighthouseResult: { finalUrl: lr.finalUrl, finalDisplayedUrl: lr.finalDisplayedUrl, fetchTime: lr.fetchTime, categories, audits }
  }
}

module.exports = { runPsi, slimPsi, psiUrl, KEEP_AUDITS }
