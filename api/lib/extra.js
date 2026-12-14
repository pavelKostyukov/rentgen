'use strict'
// Проверки, которых нет у Google, но которые важны владельцу: можно ли позвонить и оставить заявку,
// стоит ли Метрика, есть ли карта сайта, не истекает ли сертификат, как выглядит ссылка в мессенджере.
const tls = require('node:tls')
const { safeGet, assertPublicHost } = require('./net')

const r = (st, extra) => Object.assign({ st }, extra || {})

function checkPhone(html){
  if (/href\s*=\s*["']?\s*tel:/i.test(html)) return r('ok')
  const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
  if (/(?:\+7|\b8)[\s(.-]*\d{3}[\s).-]*\d{3}[\s.-]*\d{2}[\s.-]*\d{2}\b/.test(text)) return r('warn', { value: 'не нажимается' })
  return r('bad')
}

function checkLeadWay(html){
  const ways = []
  if (/<form[\s>]/i.test(html)) ways.push('форма')
  if (/(wa\.me\/|api\.whatsapp\.com|whatsapp:\/\/)/i.test(html)) ways.push('WhatsApp')
  if (/href\s*=\s*["']?(?:https?:\/\/)?(t\.me|telegram\.me)\//i.test(html)) ways.push('Telegram')
  if (/(vk\.me\/|vk\.com\/(?:im|write))/i.test(html)) ways.push('VK')
  if (/max\.ru\//i.test(html)) ways.push('MAX')
  if (/(jivo|jivosite|bitrix24|chatra|livetex|carrotquest|talk-me|envybox|callbackkiller|calltouch)/i.test(html)) ways.push('чат')
  return ways.length ? r('ok', { value: ways.slice(0, 3).join(', ') }) : r('bad')
}

function checkAnalytics(html){
  if (/(mc\.yandex\.(ru|com)\/(metrika|watch)|ym\(\s*\d+)/i.test(html)) return r('ok')
  if (/(googletagmanager\.com|google-analytics\.com|gtag\()/i.test(html)) return r('warn', { value: 'только Google' })
  return r('bad')
}

function metaContent(html, prop){
  const re = new RegExp('<meta[^>]+(?:property|name)\\s*=\\s*["\']' + prop.replace(':', '\\:') + '["\'][^>]*>', 'i')
  const m = re.exec(html)
  if (!m) return ''
  const c = /content\s*=\s*["']([^"']*)["']/i.exec(m[0])
  return c ? c[1].trim() : ''
}
function checkPreview(html){
  const t = metaContent(html, 'og:title'), img = metaContent(html, 'og:image')
  return t && img ? r('ok') : t || img ? r('warn', { value: img ? 'нет заголовка' : 'нет картинки' }) : r('bad')
}

// 152-ФЗ: есть ли ссылка на политику обработки данных и галочка согласия в формах
function checkPolicy(html){
  const links = html.match(/<a\b[^>]*>[\s\S]{0,300}?<\/a>/gi) || []
  const hit = links.some(a => /(политик|конфиденциальн|персональн|privacy|policy|soglasie|politika)/i.test(a))
  return hit ? r('ok') : r('bad')
}
function checkConsent(html){
  const forms = html.match(/<form\b[\s\S]*?<\/form>/gi) || []
  if (!forms.length) return r('na', { note: 'На странице нет формы' })
  const withPhone = forms.filter(f => /type\s*=\s*["']?(tel|email)|name\s*=\s*["']?[^"'>]*(phone|tel|email|телефон)/i.test(f))
  const target = withPhone.length ? withPhone : forms
  const ok = target.every(f => /type\s*=\s*["']?checkbox/i.test(f) && /(соглас|персональн|политик)/i.test(f) ||
    /(нажимая|отправляя)[^<]{0,80}(соглаша|даёте согласие|даете согласие)/i.test(f))
  return ok ? r('ok') : r('bad')
}

async function checkSitemap(origin, get){
  const urls = []
  try {
    const rb = await get(origin + '/robots.txt', { maxBytes: 200_000 })
    if (rb.status === 200) for (const m of rb.text.matchAll(/^\s*sitemap\s*:\s*(\S+)/gim)) urls.push(m[1])
  } catch (e) {}
  urls.push(origin + '/sitemap.xml')
  for (const u of [...new Set(urls)].slice(0, 3)) {
    try {
      const sm = await get(u, { maxBytes: 300_000 })
      if (sm.status === 200 && /<(urlset|sitemapindex)[\s>]/i.test(sm.text)) return r('ok')
    } catch (e) {}
  }
  return r('bad')
}

function certDaysLeft(host, port = 443, timeoutMs = 8000){
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host, port, servername: host, rejectUnauthorized: false, timeout: timeoutMs }, () => {
      const cert = sock.getPeerCertificate()
      const authorized = sock.authorized
      sock.end()
      if (!cert || !cert.valid_to) return reject(new Error('NO_CERT'))
      resolve({ days: Math.floor((new Date(cert.valid_to) - Date.now()) / 86400000), authorized })
    })
    sock.on('timeout', () => { sock.destroy(); reject(new Error('TIMEOUT')) })
    sock.on('error', reject)
  })
}
async function checkSsl(host, certFn){
  try {
    await assertPublicHost(host)
    const { days, authorized } = await certFn(host)
    if (days < 0) return r('bad', { value: 'истёк' })
    if (!authorized) return r('bad', { value: 'не доверенный' })
    const value = days + ' дн.'
    return days < 14 ? r('bad', { value }) : days < 30 ? r('warn', { value }) : r('ok', { value })
  } catch (e) {
    return r('bad', { value: 'нет' })
  }
}

async function extraChecks(target, { get = safeGet, certFn = certDaysLeft } = {}){
  const u = new URL(target.url)
  const origin = u.protocol + '//' + u.host
  const out = {}
  const pageP = get(target.url).catch(() => null)
  const [page, sitemap, ssl] = await Promise.all([pageP, checkSitemap(origin, get), checkSsl(u.hostname, certFn)])
  if (page && page.status < 400 && page.text) {
    out.phone = checkPhone(page.text)
    out.leadWay = checkLeadWay(page.text)
    out.analytics = checkAnalytics(page.text)
    out.preview = checkPreview(page.text)
    out.policy = checkPolicy(page.text)
    out.consent = checkConsent(page.text)
  } else {
    const na = r('na', { note: 'Не удалось скачать страницу' })
    Object.assign(out, { phone: na, leadWay: na, analytics: na, preview: na, policy: na, consent: na })
  }
  out.sitemap = sitemap
  out.ssl = ssl
  return out
}

module.exports = { extraChecks, checkPhone, checkLeadWay, checkAnalytics, checkPreview, checkPolicy, checkConsent, checkSitemap, checkSsl }
