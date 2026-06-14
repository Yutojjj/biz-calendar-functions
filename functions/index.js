/**
 * biz-calendar Cloud Functions
 * 
 * sendScheduledNotifications:
 *   1分ごとに起動し、通知時刻を過ぎた予定をFCMで全端末に送信する。
 *   送信済みフラグをFirestoreに書き込み、重複送信を防ぐ。
 */

const { onSchedule } = require('firebase-functions/v2/scheduler');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');

initializeApp();

const db = getFirestore();
const messaging = getMessaging();

exports.sendScheduledNotifications = onSchedule(
  {
    schedule: 'every 1 minutes',
    timeZone: 'Asia/Tokyo',
    region: 'asia-northeast1',   // 東京リージョン
  },
  async () => {
    const now = Date.now();

    // ────────────────────────────────────────
    // 1. FCMトークンを全件取得
    // ────────────────────────────────────────
    const tokensSnap = await db.collection('fcm_tokens').get();
    if (tokensSnap.empty) {
      console.log('FCMトークンなし。スキップ。');
      return;
    }
    const tokens = tokensSnap.docs.map(d => d.data().token).filter(Boolean);
    if (tokens.length === 0) return;

    // ────────────────────────────────────────
    // 2. app/data から events を取得
    // ────────────────────────────────────────
    const dataSnap = await db.doc('app/data').get();
    if (!dataSnap.exists) {
      console.log('app/data が存在しない。スキップ。');
      return;
    }
    const appData = dataSnap.data();
    const events = appData.events || {};   // { "YYYY-MM-DD": [ {...}, ... ] }

    // ────────────────────────────────────────
    // 3. 送信済みキーを管理するドキュメント
    //    sent_notifications/{YYYYMMDD_HHmm_eventId_notifIdx}
    // ────────────────────────────────────────
    const sentRef = db.collection('sent_notifications');

    const sendPromises = [];

    for (const [dateKey, evList] of Object.entries(events)) {
      if (!Array.isArray(evList)) continue;

      for (const ev of evList) {
        if (!Array.isArray(ev.notifDates) || ev.notifDates.length === 0) continue;

        const dateLabel = dateKey.replace(/^(\d+)-(\d+)-(\d+)$/, '$2月$3日');
        const taskLabel = (ev.tasks || []).join('・') || '予定';
        const title    = '業務カレンダー';
        const body     = `${dateLabel} ${taskLabel}`;

        ev.notifDates.forEach((nd, ndIdx) => {
          const ts = nd.timestamp;
          if (!ts || typeof ts !== 'number') return;

          // 通知時刻 ± 1分以内かつ未来すぎないもの
          const diff = now - ts;
          if (diff < 0 || diff > 2 * 60 * 1000) return; // 0〜2分以内

          // 送信済みキー（重複防止）
          const sentKey = `${dateKey}_${ts}_${ev.id || ndIdx}_${ndIdx}`;

          sendPromises.push(
            (async () => {
              // 送信済みチェック
              const sentDoc = await sentRef.doc(sentKey).get();
              if (sentDoc.exists) return; // 送信済みスキップ

              // FCM マルチキャスト送信
              const message = {
                notification: { title, body },
                tokens,
                android: {
                  notification: {
                    icon: 'ic_notification',
                    sound: 'default',
                  },
                },
                apns: {
                  payload: {
                    aps: {
                      sound: 'default',
                      badge: 1,
                    },
                  },
                },
              };

              try {
                const res = await messaging.sendEachForMulticast(message);
                console.log(`送信完了: ${sentKey} / 成功=${res.successCount} 失敗=${res.failureCount}`);

                // 失敗トークンを削除（無効トークンのクリーンアップ）
                const deleteOps = [];
                res.responses.forEach((r, i) => {
                  if (!r.success) {
                    const errCode = r.error?.code || '';
                    if (
                      errCode.includes('registration-token-not-registered') ||
                      errCode.includes('invalid-registration-token')
                    ) {
                      const badToken = tokens[i];
                      const badDocId = badToken.slice(0, 40);
                      deleteOps.push(db.collection('fcm_tokens').doc(badDocId).delete());
                      console.log(`無効トークン削除: ${badDocId}`);
                    }
                  }
                });
                await Promise.all(deleteOps);

                // 送信済みフラグを書き込み
                await sentRef.doc(sentKey).set({
                  sentAt: FieldValue.serverTimestamp(),
                  dateKey,
                  evId: ev.id || '',
                  ndIdx,
                  title,
                  body,
                });
              } catch (err) {
                console.error(`FCM送信エラー: ${sentKey}`, err);
              }
            })()
          );
        });
      }
    }

    await Promise.all(sendPromises);
    console.log(`処理完了。チェックした通知候補: ${sendPromises.length}件`);
  }
);
