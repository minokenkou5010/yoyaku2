# Webプレビューの公開・配信手順（yoyaku2）

このフォルダ（`yoyaku2`）は、美濃市健康文化交流センター施設予約サイトの
**ブラウザだけで動く静的Webプレビュー（モック／デモ）** です。
ビルド不要で、どの静的ホスティングにもそのまま載せられます。

- 入口（エントリ）: ルートの **`index.html`** → `preview/index.html` へ自動リダイレクト
- 予約フロー本体: `preview/index.html`
- キャンセル画面: `preview/cancel.html`
- 共通ロジック・サンプルデータ: `preview/mock.js`
- 施設写真: `preview/images/...`（相対パス・すべて小文字。Linuxホストでも壊れません）
- GAS本体ソース: `gas-src/`（静的配信では使いませんが、ソースとして保持）

> ⚠ **重要（デモである旨の注記）**
> これはGASバックエンドに接続しない**モック（デモ）**です。
> - 実データ保存・Googleカレンダー登録・確認メール送信は**一切行いません**。
> - 管理画面のログイン（**管理者ID: `admin5010` ／ パスワード: `user5010`**）は
>   ブラウザ内で照合する**デモ実装でセキュアではありません**。
> - 公開すると、この管理画面デモのパスワードは**ソースを見れば誰でも分かります**。
>   不特定多数に公開する場合はこの点に十分ご注意ください。

---

## 1. ローカルでhttp配信して動作確認する

`file://` でも動きますが、本番に近いhttp配信で確認する場合は、`yoyaku2` フォルダ内で
次のいずれかを実行し、表示されたURL（例 `http://localhost:8080`）にアクセスします。
ルートにアクセスすると自動で `preview/index.html` が開きます。

```powershell
# 方法A: Node.js（npx serve）。ポートは自動表示されます。
npx serve .

# 方法B: Python が入っていれば
python -m http.server 8080
```

`package.json` にもショートカットを用意しています。

```powershell
npm start          # npx serve .
npm run serve:python   # python -m http.server 8080
```

---

## 2. 無料で公開する（どのPC・スマホからもWebで見られるようにする）

いずれの方法もビルド不要です。**ルートの `index.html` が入口**になります。

### (a) GitHub Pages

1. GitHub で新しいリポジトリを作成（例: `yoyaku2-preview`）。
2. この `yoyaku2` フォルダの中身をそのまま push する。

   ```powershell
   cd C:\Users\got_m\OneDrive\Desktop\yoyaku2
   git init
   git add .
   git commit -m "静的Webプレビュー（モック）を公開用に整備"
   git branch -M main
   git remote add origin https://github.com/<ユーザー名>/yoyaku2-preview.git
   git push -u origin main
   ```

3. リポジトリの **Settings → Pages** で、Source を `Deploy from a branch`、
   Branch を `main` / `/ (root)` に設定して保存。
4. 数十秒〜数分で `https://<ユーザー名>.github.io/yoyaku2-preview/` が公開されます。
   ルートにアクセスすると `preview/index.html` のプレビューが開きます。

> ルートに `.nojekyll` を置いてあるため、Jekyll処理がスキップされ、
> `preview/` などのサブフォルダや先頭が `_` のファイルも確実に配信されます。

### (b) Netlify

最も手軽なのはドラッグ＆ドロップです。

1. <https://app.netlify.com/drop> を開く。
2. `yoyaku2` フォルダをブラウザにドラッグ＆ドロップ。
3. 数秒で `https://<ランダム名>.netlify.app` が払い出され、即公開されます。

CLI を使う場合:

```powershell
npm install -g netlify-cli
cd C:\Users\got_m\OneDrive\Desktop\yoyaku2
netlify deploy            # プレビューURL
netlify deploy --prod     # 本番URL
```

> 同梱の `netlify.toml`（`publish = "."`／ビルドコマンドなし）により、
> フォルダのルートがそのまま公開されます。

### (c) Cloudflare Pages / Vercel（概略）

- **Cloudflare Pages**: GitHubリポジトリを連携し、ビルドコマンドは空、
  出力ディレクトリ（ビルド出力先）は `/`（ルート）を指定するだけで公開できます。
- **Vercel**: リポジトリをインポートし、フレームワークは「Other（静的）」、
  ビルド設定なしでデプロイできます。ルートの `index.html` が入口になります。

### (d) 一時的に自分のPCから共有する（トンネル）

公開ホスティングに上げず、ローカル起動中のサイトを一時的に外部共有したい場合:

```powershell
# 先に「1.」のローカルhttp配信を起動しておく（例: http://localhost:8080）

# Cloudflare Tunnel（cloudflared）
cloudflared tunnel --url http://localhost:8080

# または ngrok
ngrok http 8080
```

払い出された一時URLを共有すれば、他のPC・スマホからアクセスできます
（PC・トンネルを止めると無効になります）。

---

## 3. 補足

- このプレビューは**ビルド不要の純粋な静的サイト**です（HTML/CSS/JSのみ）。
- 画像・スクリプトはすべて**相対パス**で、ファイル名も小文字に統一されているため、
  大文字小文字を区別するLinux系ホストでもリンク切れしません。
- 公開後に内容を変えたい場合は、`preview/` 配下を編集して再デプロイ（またはpush）してください。
