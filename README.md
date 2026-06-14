# biz-calendar Cloud Functions デプロイ手順

## 前提
- Node.js 20以上
- Firebase CLIインストール済み (`npm install -g firebase-tools`)
- `biz-calendar-7bbf8` プロジェクトにオーナー権限あり
- **Blaze（従量課金）プラン**に切り替え済み（Cloud Schedulerが必要）

---

## 手順

### 1. Firebase CLIログイン
```bash
firebase login
```

### 2. プロジェクト設定
```bash
firebase use biz-calendar-7bbf8
```

### 3. 依存パッケージインストール
```bash
cd functions
npm install
cd ..
```

### 4. デプロイ
```bash
firebase deploy --only functions
```

デプロイ完了後、Firebaseコンソール → Functions に
`sendScheduledNotifications` が表示されればOK。

---

## 動作確認

1. アプリを開いて予定に通知時刻を設定・保存する
2. **アプリを完全に閉じる**
3. 設定した時刻になると通知が届く（最大1分の遅延あり）

---

## Firestore コレクション構成

| コレクション | 用途 |
|---|---|
| `app/data` | 予定データ（eventsにnotifDates含む） |
| `fcm_tokens/{tokenId}` | 端末のFCMトークン |
| `sent_notifications/{key}` | 送信済みフラグ（重複防止） |

---

## 注意事項

- **iPhone**: Safari で「共有 → ホーム画面に追加」してPWAとして起動した場合のみ通知が届きます（FCMではなくWeb Push）
- **Android**: Chrome PWAまたはブラウザで通知許可済みであれば届きます
- 古い `sent_notifications` ドキュメントは手動または定期的に削除してください（1ヶ月に1回程度）
