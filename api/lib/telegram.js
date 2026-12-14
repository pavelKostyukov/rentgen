'use strict'
// Уведомление владельцу в Telegram. Без токена и номера чата молча ничего не делает.
async function notify(text, { token = process.env.TG_TOKEN, chatId = process.env.TG_CHAT, fetchImpl = fetch } = {}){
  if (!token || !chatId) return false
  try {
    const resp = await fetchImpl('https://api.telegram.org/bot' + token + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 3500), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(5000)
    })
    return resp.ok
  } catch (e) { return false }
}
module.exports = { notify }
