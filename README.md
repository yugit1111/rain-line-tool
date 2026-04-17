# rain-line-tool

個人用の最小構成ツールです。**毎日 1 回、明日（日本時間）の天気を確認**し、**雨の可能性が高ければ、自分専用の Discord チャンネルに Incoming Webhook で投稿**します。
`
- Node.js のスクリプトのみ（画面 UI はなし）
- 天気は **Open-Meteo**（無料・API キー不要）
- 通知は **Discord Incoming Webhook**（`fetch` で `content` のみ POST）
- ローカルでは **`.env` + dotenv** で設定しやすく
- **GitHub Actions** では **Secrets** のみ（`.env` は使わない）
- **FORCE_NOTIFY** / **DRY_RUN** でテスト・確認がしやすい

---

## 必要な環境

- **Node.js 18 以上**（標準の `fetch` が使えること）
- Discord で **Incoming Webhook** を 1 本作成できること（サーバー管理権限があるチャンネル）

---

## Discord Webhook URL の取得方法

1. Discord で通知したい**サーバー**を開き、**チャンネル設定**（歯車）を開く。
2. **連携サービス** → **ウェブフック**（または Webhook）を選ぶ。
3. **新しいウェブフック**を作成し、名前を付けて **URL をコピー**する。URL は `https://discord.com/api/webhooks/...` 形式。
4. この URL を `.env` の `DISCORD_WEBHOOK_URL`、または GitHub の Repository secret に設定する。**リポジトリに平文コミットしない**こと。

---

## セットアップ

1. プロジェクトのフォルダでターミナルを開く。
2. 依存関係を入れる。

```bash
npm install
```

3. **`.env.example` をコピーして `.env` を作る**。

```powershell
Copy-Item .env.example .env
```

4. `.env` を開き、**必須の 3 つ**（`DISCORD_WEBHOOK_URL` / `WEATHER_LAT` / `WEATHER_LON`）に値を入れる。

---

## 環境変数（必須）

| 名前 | 説明 |
|------|------|
| `DISCORD_WEBHOOK_URL` | Discord Incoming Webhook の URL |
| `WEATHER_LAT` | 予報地点の緯度（例: 東京駅付近 `35.681236`） |
| `WEATHER_LON` | 予報地点の経度（例: `139.767125`） |

### 任意（ローカル検証用）

| 名前 | 説明 |
|------|------|
| `FORCE_NOTIFY` | `true` のとき、雨でなくても送信（本文は `[テスト送信] …` で始まる） |
| `DRY_RUN` | `true` のとき、Webhook は呼ばず、送る予定の本文だけログ出力 |

`FORCE_NOTIFY` と `DRY_RUN` は同時に `true` にできます。

---

## ローカルでの実行（`.env` 推奨）

プロジェクト直下に `.env` があれば `weather.js` 起動時に dotenv が読み込みます。

```bash
npm start
```

または `node weather.js`。`.env` がない場合はシェルで環境変数を設定しても動きます。

---

## npm scripts

| コマンド | 内容 |
|----------|------|
| `npm start` | `node weather.js` |
| `npm run weather` | 同上 |
| `npm run test:notify` | 同上（テスト送信は `FORCE_NOTIFY=true` を付ける） |
| `npm run dry-run` | `DRY_RUN=true` |
| `npm run dry-run:notify` | `FORCE_NOTIFY` + `DRY_RUN` |

---

## PowerShell での例（`.env` なし）

```powershell
$env:DISCORD_WEBHOOK_URL = "https://discord.com/api/webhooks/..."
$env:WEATHER_LAT = "35.681236"
$env:WEATHER_LON = "139.767125"
node weather.js
```

---

## テスト手順（おすすめ）

1. **`DRY_RUN=true`** （または `npm run dry-run`）で天気取得とログを確認する。
2. **`FORCE_NOTIFY=true`** で実送信し、Discord に届くか確認する。
3. **通常モード**（フラグなし）で動作を確認する。

---

## 通知条件（通常モード）

日本時間の**明日**の **6:00〜21:00**（各時台）で、**降水確率 50% 以上**または **1 時間あたり降水量 1mm 以上**が **1 時間でも**あれば「雨」として Discord に 1 回投稿します。該当がなければ何もしません。本文には、その時間帯で**最初に条件を満たした時刻**（例: `9:00`）を入れます。

通常時の例：

```text
明日 9:00ごろから雨降るンゴ☔
```

時刻が取れない場合のフォールバック：

```text
明日、雨降るンゴ☔
```

`FORCE_NOTIFY=true`（予報から時刻が取れるとき）の例：

```text
[テスト送信] 明日 9:00ごろから雨降るンゴ☔
```

`FORCE_NOTIFY=true` で時刻が取れないとき：

```text
[テスト送信] 明日、雨降るンゴ☔
```

---

## 月〜金のみ通知（土日はスキップ）

今日が日本時間で土曜または日曜のとき、**通常モード**では通知しません。土日に動作確認する場合は **`FORCE_NOTIFY=true`** のときのみ送信されます。

---

## GitHub Actions

**Settings → Secrets and variables → Actions** に次を登録します。

| Secret | 内容 |
|--------|------|
| `DISCORD_WEBHOOK_URL` | Webhook URL |
| `WEATHER_LAT` | 緯度 |
| `WEATHER_LON` | 経度 |

ワークフローは `npm ci` 後に `node weather.js` を実行します。定期は UTC `0 12 * * *`（約12:00 UTC = 21:00 JST）、**手動実行 workflow_dispatch** も可能です。本番ワークフローでは `FORCE_NOTIFY` / `DRY_RUN` は設定していません。

---

## ファイル構成

| ファイル | 役割 |
|----------|------|
| `package.json` | 依存関係・scripts |
| `weather.js` | 天気取得・判定・Discord 送信 |
| `.env.example` | 環境変数のひな形 |
| `.github/workflows/rain-notify.yml` | 定期・手動実行 |

---

## ライセンス

個人用。必要に応じて変更してください。