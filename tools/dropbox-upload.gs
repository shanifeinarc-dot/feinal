/**
 * FEINAL: receives files from the site questionnaires and saves them in Dropbox.
 *
 * Runs as a Google Apps Script web app under Shani's Google account.
 * The Dropbox key never appears on the public site: it is stored in this
 * script's private properties during the one-time setup (open the web app
 * URL in a browser and follow the steps).
 *
 * Files land in:  ROOT/<YYYY-MM-DD> - <business> - <contact>/<file type>/<file name>
 * Existing files are never overwritten (Dropbox renames the new one).
 */

var ROOT = '/שולחן עבודה/אדריכלות עבודה/קבצים מלקוחות';
var MAX_BYTES = 16 * 1024 * 1024;
var ALLOWED_EXT = /\.(pdf|dwg|dxf|jpg|jpeg|png|heic|heif|webp|gif|svg|ai|eps|psd|tif|tiff|bmp|doc|docx|xls|xlsx|zip|skp|rvt)$/i;

var props = PropertiesService.getScriptProperties();

function doPost(e) {
  try {
    var req = JSON.parse(e.postData.contents);
    if (!props.getProperty('REFRESH_TOKEN')) return json_({ ok: false, error: 'not_configured' });

    var name = clean_(req.fileName, 120) || 'file';
    if (!ALLOWED_EXT.test(name)) return json_({ ok: false, error: 'type' });
    var bytes = Utilities.base64Decode(String(req.data || ''));
    if (!bytes.length || bytes.length > MAX_BYTES) return json_({ ok: false, error: 'size' });

    var day = Utilities.formatDate(new Date(), 'Asia/Jerusalem', 'yyyy-MM-dd');
    var folder = [day, clean_(req.biz, 60) || 'ללא שם עסק', clean_(req.contact, 40)].filter(String).join(' - ');
    var path = ROOT + '/' + folder + '/' + (clean_(req.kind, 40) || 'קבצים') + '/' + name;

    var res = UrlFetchApp.fetch('https://content.dropboxapi.com/2/files/upload', {
      method: 'post',
      contentType: 'application/octet-stream',
      headers: {
        Authorization: 'Bearer ' + accessToken_(),
        'Dropbox-API-Arg': asciiJson_({ path: path, mode: 'add', autorename: true, mute: false })
      },
      payload: bytes,
      muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) {
      console.error('Dropbox upload failed', res.getResponseCode(), res.getContentText());
      return json_({ ok: false, error: 'dropbox' });
    }
    return json_({ ok: true, folder: folder });
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: 'server' });
  }
}

/* ---------- one-time setup page ---------- */

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (props.getProperty('REFRESH_TOKEN')) {
    return html_('<h2>✓ החיבור ל־Dropbox פעיל</h2><p>אין צורך לעשות כאן כלום. אפשר לסגור את הדף.</p>');
  }
  if (p.code && p.key) {
    var verifier = props.getProperty('PKCE_VERIFIER');
    var res = UrlFetchApp.fetch('https://api.dropboxapi.com/oauth2/token', {
      method: 'post',
      payload: { code: p.code.trim(), grant_type: 'authorization_code', client_id: p.key.trim(), code_verifier: verifier },
      muteHttpExceptions: true
    });
    var data = JSON.parse(res.getContentText() || '{}');
    if (!data.refresh_token) {
      return html_('<h2>משהו לא הצליח</h2><p>ייתכן שהקוד כבר שומש או שפג תוקפו. חזרי לדף הקודם והתחילי שוב משלב 1.</p><pre>' + escape_(res.getContentText()) + '</pre>');
    }
    props.setProperties({ APP_KEY: p.key.trim(), REFRESH_TOKEN: data.refresh_token });
    props.deleteProperty('PKCE_VERIFIER');
    return html_('<h2>✓ מעולה, החיבור הושלם</h2><p>מעכשיו קבצים מהשאלונים יגיעו לתיקייה:<br><b>' + escape_(ROOT) + '</b></p>');
  }
  if (p.key) {
    var v = Utilities.getUuid() + Utilities.getUuid().replace(/-/g, '');
    props.setProperty('PKCE_VERIFIER', v);
    var challenge = Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, v, Utilities.Charset.US_ASCII)).replace(/=+$/, '');
    var url = 'https://www.dropbox.com/oauth2/authorize?response_type=code&token_access_type=offline&code_challenge_method=S256'
      + '&client_id=' + encodeURIComponent(p.key.trim()) + '&code_challenge=' + challenge;
    return html_('<h2>שלב 2 מתוך 2</h2><p>1. לחצי כאן, התחברי ל־Dropbox ואשרי: <a target="_blank" href="' + url + '">אישור ב־Dropbox</a></p>'
      + '<p>2. Dropbox יציג קוד. העתיקי אותו לכאן:</p>'
      + '<form method="get" action="' + ScriptApp.getService().getUrl() + '" target="_top"><input type="hidden" name="key" value="' + escape_(p.key) + '">'
      + '<input name="code" placeholder="הקוד מ־Dropbox" required style="width:100%;padding:10px"><br><br><button style="padding:10px 20px">סיום</button></form>');
  }
  return html_('<h2>חיבור השאלונים ל־Dropbox: שלב 1 מתוך 2</h2><p>הדביקי כאן את ה־App key מ־Dropbox:</p>'
    + '<form method="get" action="' + ScriptApp.getService().getUrl() + '" target="_top"><input name="key" placeholder="App key" required style="width:100%;padding:10px"><br><br><button style="padding:10px 20px">המשך</button></form>');
}

/* ---------- helpers ---------- */

function accessToken_() {
  var cache = CacheService.getScriptCache();
  var t = cache.get('AT');
  if (t) return t;
  var res = UrlFetchApp.fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'post',
    payload: { grant_type: 'refresh_token', refresh_token: props.getProperty('REFRESH_TOKEN'), client_id: props.getProperty('APP_KEY') }
  });
  var data = JSON.parse(res.getContentText());
  cache.put('AT', data.access_token, Math.min(21600, (data.expires_in || 14400) - 300));
  return data.access_token;
}

function clean_(s, max) {
  return String(s || '').replace(/[\/\\:*?"<>|\u0000-\u001f]/g, ' ').replace(/\.{2,}/g, '.').replace(/\s+/g, ' ').trim().slice(0, max);
}

/* Dropbox-API-Arg must be ASCII: escape everything else as \uXXXX */
function asciiJson_(o) {
  return JSON.stringify(o).replace(/[\u007f-￿]/g, function (c) { return '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4); });
}

function escape_(s) {
  return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function html_(body) {
  return HtmlService.createHtmlOutput('<div dir="rtl" style="font-family:Arial,sans-serif;max-width:560px;margin:30px auto;line-height:1.6">' + body + '</div>')
    .setTitle('FEINAL - חיבור ל-Dropbox');
}
