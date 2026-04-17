/**
 * rain-line-tool / weather.js
 *
 * 明日（日本時間）の 6:00〜21:00 に、雨の可能性が高い時間帯があるか判定し、
 * あれば Discord（Incoming Webhook）に通知します（明日 6:00〜21:00 で最初に雨と判定した時刻を本文に含みます）。
 *
 * 実行: node weather.js
 * 前提: Node.js 18+（標準の fetch が使える）
 *
 * ローカルでは .env（dotenv）から環境変数を読み込みます。
 * GitHub Actions では Secrets がそのまま process.env に入るため .env は不要です。
 */
require("dotenv").config();

// ---------------------------------------------------------------------------
// 定数（ロジックを変えやすいようにまとめる）
// ---------------------------------------------------------------------------

/**
 * この日付を「日本時間で過ぎた」あとは一切通知しない（FORCE_NOTIFY も不可）。YYYY-MM-DD。
 * `null` のときは無期限（常に有効）。
 */
const SERVICE_END_YMD = null;

/** 判定する時間帯（日本時間・時のみ。6〜21 の各時台を対象） */
const WINDOW_START_HOUR = 6;
const WINDOW_END_HOUR = 21;

/** 降水確率がこの値以上なら「雨の可能性あり」とみなす（%） */
const RAIN_PROB_THRESHOLD = 50;

/** 1時間あたりの降水量がこの値以上なら「雨」とみなす（mm） */
const RAIN_PRECIP_THRESHOLD = 1;

/** Open-Meteo の予報 API（無料・キー不要） */
const OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast";

/** 通知本文の末尾（時刻付き・フォールバックの両方で共通） */
const NOTIFY_TAIL = "雨降るンゴ☔";

// ---------------------------------------------------------------------------
// 環境変数
// ---------------------------------------------------------------------------

/**
 * 起動時に必要な環境変数をチェックする。
 * 足りなければメッセージを出して process.exit(1) する。
 */
function requireEnv(name) {
  const v = process.env[name];
  if (v === undefined || String(v).trim() === "") {
    console.error(`[エラー] 環境変数 ${name} が設定されていません。`);
    process.exit(1);
  }
  return String(v).trim();
}

/**
 * 緯度・経度は数値として読む（不正なら終了）
 */
function requireNumberEnv(name) {
  const raw = requireEnv(name);
  const n = Number(raw);
  if (Number.isNaN(n)) {
    console.error(`[エラー] 環境変数 ${name} は数値にしてください（現在の値: ${raw}）`);
    process.exit(1);
  }
  return n;
}

/**
 * FORCE_NOTIFY / DRY_RUN など「真偽フラグ」用。
 * true / 1 / yes（大文字小文字無視）なら true。
 * @param {string} name process.env のキー
 * @returns {boolean}
 */
function envFlag(name) {
  const v = process.env[name];
  if (v === undefined) return false;
  const s = String(v).trim().toLowerCase();
  return s === "true" || s === "1" || s === "yes";
}

// ---------------------------------------------------------------------------
// 日付・日本時間・稼動条件
// ---------------------------------------------------------------------------

const TZ_TOKYO = "Asia/Tokyo";

/**
 * 指定した Date を「日本時間のカレンダー日」として YYYY-MM-DD の文字列にする
 * @param {Date} d
 * @returns {string}
 */
function formatDateInTokyo(d) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ_TOKYO,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const y = parts.find((p) => p.type === "year").value;
  const m = parts.find((p) => p.type === "month").value;
  const day = parts.find((p) => p.type === "day").value;
  return `${y}-${m}-${day}`;
}

/**
 * 「今日」の日付文字列（日本時間）
 */
function todayYmdInTokyo() {
  return formatDateInTokyo(new Date());
}

/**
 * 今日が日本時間で土曜または日曜なら true
 * @returns {boolean}
 */
function isWeekendTodayJst() {
  const wd = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ_TOKYO,
    weekday: "short",
  }).format(new Date());
  return wd === "Sat" || wd === "Sun";
}

/**
 * 日本時間の今日が SERVICE_END_YMD より後なら true（サービス終了）。
 * SERVICE_END_YMD が null / undefined / 空文字のときは無期限（常に false）。
 * @returns {boolean}
 */
function isServiceExpiredJst() {
  const end = SERVICE_END_YMD;
  if (end == null || String(end).trim() === "") return false;
  return todayYmdInTokyo() > String(end).trim();
}

/**
 * 「明日」の日付文字列（日本時間）
 * 今日の正午 JST に相当する瞬間から +24 時間し、再度 YYYY-MM-DD に整形する。
 * （日本に夏時間はないため、カレンダー上の「翌日」と一致しやすい）
 */
function tomorrowYmdInTokyo() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ_TOKYO,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(now);
  const y = Number(parts.find((p) => p.type === "year").value);
  const m = Number(parts.find((p) => p.type === "month").value) - 1;
  const day = Number(parts.find((p) => p.type === "day").value);
  const noonJstAsUtc = Date.UTC(y, m, day, 12 - 9, 0, 0);
  const tomorrow = new Date(noonJstAsUtc + 24 * 60 * 60 * 1000);
  return formatDateInTokyo(tomorrow);
}

/**
 * Open-Meteo が返す時刻文字列（例: 2025-04-15T06:00）から、日本時間の日付と時を取り出す
 * API に timezone=Asia/Tokyo を付けているので、時刻は JST として解釈してよい
 * @param {string} timeIso 例 "2025-04-15T06:00"
 * @returns {{ ymd: string, hour: number }}
 */
function parseHourlyTime(timeIso) {
  const [datePart, timePart] = timeIso.split("T");
  const hour = Number(String(timePart || "0").slice(0, 2));
  return { ymd: datePart, hour };
}

/**
 * evaluateTomorrowRainWindow が返す reasons の先頭から、表示用の時刻ラベル（例: 9:00）を取る
 * @param {string[]} reasons
 * @returns {string|null}
 */
function getFirstRainClockLabel(reasons) {
  if (!reasons || reasons.length === 0) return null;
  const first = reasons[0];
  const sep = first.indexOf(": ");
  if (sep === -1) return null;
  const timeIso = first.slice(0, sep);
  const { hour } = parseHourlyTime(timeIso);
  if (!Number.isFinite(hour)) return null;
  return `${hour}:00`;
}

/**
 * 通常通知の本文（1行・短く）
 * @param {string[]} reasons 雨判定で溜めた理由（先頭が明日ウィンドウ内で最初に該当した時刻）
 * @returns {string}
 */
function buildRainNotifyBody(reasons) {
  const clock = getFirstRainClockLabel(reasons);
  if (clock) {
    return `明日 ${clock}ごろから${NOTIFY_TAIL}`;
  }
  return `明日、${NOTIFY_TAIL}`;
}

/**
 * Discord に送る content 全文を組み立てる
 * @param {string[]} reasons
 * @param {{ forceNotify: boolean }} opts
 * @returns {string}
 */
function buildDiscordNotifyContent(reasons, opts) {
  const { forceNotify } = opts;
  const body = buildRainNotifyBody(reasons);
  if (forceNotify) {
    return `[テスト送信] ${body}`;
  }
  return body;
}

// ---------------------------------------------------------------------------
// Open-Meteo 取得
// ---------------------------------------------------------------------------

/**
 * 緯度・経度から Open-Meteo で時間別の降水確率・降水量を取得する
 * @param {number} lat
 * @param {number} lon
 * @returns {Promise<{ time: string[], precipitation_probability: (number|null)[], precipitation: (number|null)[] }>}
 */
async function fetchOpenMeteoHourly(lat, lon) {
  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    hourly: "precipitation_probability,precipitation",
    timezone: TZ_TOKYO,
    forecast_days: "3",
  });
  const url = `${OPEN_METEO_URL}?${params.toString()}`;
  console.log("[情報] Open-Meteo にリクエストします…");

  let res;
  try {
    res = await fetch(url);
  } catch (e) {
    console.error("[エラー] Open-Meteo への接続に失敗しました:", e.message || e);
    process.exit(1);
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    console.error(`[エラー] Open-Meteo が ${res.status} を返しました: ${text.slice(0, 500)}`);
    process.exit(1);
  }

  let data;
  try {
    data = await res.json();
  } catch (e) {
    console.error("[エラー] Open-Meteo の JSON の解析に失敗しました:", e.message || e);
    process.exit(1);
  }

  const hourly = data.hourly;
  if (!hourly || !Array.isArray(hourly.time)) {
    console.error("[エラー] Open-Meteo の応答に hourly.time がありません。");
    process.exit(1);
  }

  return {
    time: hourly.time,
    precipitation_probability: hourly.precipitation_probability || [],
    precipitation: hourly.precipitation || [],
  };
}

// ---------------------------------------------------------------------------
// 明日・時間帯の抽出と雨判定
// ---------------------------------------------------------------------------

/**
 * 明日の 6:00〜21:00（JST）のスライスだけ取り出し、雨判定する
 * @param {string} tomorrowYmd 例 "2025-04-15"
 * @param {{ time: string[], precipitation_probability: (number|null)[], precipitation: (number|null)[] }} hourly
 * @returns {{ isRainy: boolean, reasons: string[] }}
 */
function evaluateTomorrowRainWindow(tomorrowYmd, hourly) {
  const reasons = [];
  const n = hourly.time.length;

  for (let i = 0; i < n; i++) {
    const t = hourly.time[i];
    const { ymd, hour } = parseHourlyTime(t);
    if (ymd !== tomorrowYmd) continue;
    if (hour < WINDOW_START_HOUR || hour > WINDOW_END_HOUR) continue;

    const prob = hourly.precipitation_probability[i];
    const precip = hourly.precipitation[i];

    const probNum = prob == null ? null : Number(prob);
    const precipNum = precip == null ? null : Number(precip);

    const probHit =
      probNum != null && !Number.isNaN(probNum) && probNum >= RAIN_PROB_THRESHOLD;
    const precipHit =
      precipNum != null && !Number.isNaN(precipNum) && precipNum >= RAIN_PRECIP_THRESHOLD;

    if (probHit || precipHit) {
      const bits = [];
      if (probHit) bits.push(`降水確率 ${probNum}%（しきい値 ${RAIN_PROB_THRESHOLD}% 以上）`);
      if (precipHit) bits.push(`降水量 ${precipNum}mm（しきい値 ${RAIN_PRECIP_THRESHOLD}mm 以上）`);
      reasons.push(`${t}: ${bits.join(" / ")}`);
    }
  }

  return { isRainy: reasons.length > 0, reasons };
}

// ---------------------------------------------------------------------------
// Discord Webhook
// ---------------------------------------------------------------------------

/**
 * Discord Incoming Webhook に content で投稿する
 * @param {string} webhookUrl
 * @param {string} content
 * @param {boolean} dryRun true のとき API を呼ばず、送る予定の本文だけログに出す
 */
async function sendDiscordWebhook(webhookUrl, content, dryRun) {
  if (dryRun) {
    console.log("[情報] DRY_RUN が有効のため、Discord へは送信しません。");
    console.log(`[DRY_RUN] 送る予定だったメッセージ本文:\n${content}`);
    return;
  }

  console.log("[情報] Discord Webhook に送信します…");
  const body = { content };

  let res;
  try {
    res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (e) {
    console.error("[エラー] Discord Webhook への接続に失敗しました:", e.message || e);
    process.exit(1);
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    console.error(`[エラー] Discord が ${res.status} を返しました: ${errText.slice(0, 500)}`);
    process.exit(1);
  }

  console.log("[情報] Discord への送信に成功しました。");
}

// ---------------------------------------------------------------------------
// メイン
// ---------------------------------------------------------------------------

async function main() {
  const forceNotify = envFlag("FORCE_NOTIFY");
  const dryRun = envFlag("DRY_RUN");

  console.log("--- rain-line-tool 開始 ---");
  console.log(`[情報] 日本時間の「今日」: ${todayYmdInTokyo()}`);

  if (isServiceExpiredJst()) {
    console.log(
      `[情報] サービス終了日（${SERVICE_END_YMD}・日本時間）を過ぎているため、通知は行いません（FORCE_NOTIFY も無効）。`
    );
    console.log("--- rain-line-tool 正常終了 ---");
    return;
  }

  if (forceNotify) {
    console.log("[情報] FORCE_NOTIFY が有効です。雨判定を無視して通知します。");
  }
  if (dryRun) {
    console.log("[情報] DRY_RUN が有効です。実際の Webhook 送信は行いません（内容はログに出力します）。");
  }

  // 土曜・日曜は通常モードでは何もしない（テストは FORCE_NOTIFY のみ）
  if (isWeekendTodayJst() && !forceNotify) {
    console.log("[情報] 今日は土日（日本時間）のため、通常の雨通知はスキップします。");
    console.log("[情報] テストしたい場合は FORCE_NOTIFY=true を指定してください。");
    console.log("--- rain-line-tool 正常終了 ---");
    return;
  }

  const webhookUrl = requireEnv("DISCORD_WEBHOOK_URL");
  const lat = requireNumberEnv("WEATHER_LAT");
  const lon = requireNumberEnv("WEATHER_LON");

  const tomorrowYmd = tomorrowYmdInTokyo();
  console.log(`[情報] 判定対象の「明日」（日本時間）: ${tomorrowYmd}`);
  console.log(
    `[情報] 時間帯: 明日 ${WINDOW_START_HOUR}:00〜${WINDOW_END_HOUR}:00（降水確率 ${RAIN_PROB_THRESHOLD}% 以上、または降水量 ${RAIN_PRECIP_THRESHOLD}mm 以上で雨判定）`
  );
  console.log(`[情報] 地点: 緯度 ${lat}, 経度 ${lon}`);

  const hourly = await fetchOpenMeteoHourly(lat, lon);
  const { isRainy, reasons } = evaluateTomorrowRainWindow(tomorrowYmd, hourly);

  if (isRainy) {
    console.log("[結果] 雨判定: 該当する時間帯がありました。");
    for (const r of reasons) {
      console.log(`  - ${r}`);
    }
  } else {
    console.log("[結果] 明日の指定時間帯では雨判定になりませんでした。");
  }

  const shouldNotify = forceNotify || isRainy;

  if (!shouldNotify) {
    console.log("[結果] Discord には送りません。");
    console.log("--- rain-line-tool 正常終了 ---");
    return;
  }

  const messageText = buildDiscordNotifyContent(reasons, { forceNotify });

  if (forceNotify) {
    console.log("[情報] FORCE_NOTIFY が有効なので通知を送信します。");
  }

  await sendDiscordWebhook(webhookUrl, messageText, dryRun);
  console.log("--- rain-line-tool 正常終了 ---");
}

main().catch((e) => {
  console.error("[エラー] 予期しない例外:", e);
  process.exit(1);
});
