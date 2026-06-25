/**
 * biz-calendar Cloud Functions
 * 
 * sendScheduledNotifications:
 *   1分ごとに起動し、通知時刻を過ぎた予定をFCM（Android）と
 *   Web Push（iPhone）の両方で全端末に送信する。
 */

const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');

const VAPID_PRIVATE_KEY = defineSecret('VAPID_PRIVATE_KEY');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');
const webpush = require('web-push');

initializeApp();

const db = getFirestore();
const messaging = getMessaging();

// VAPIDキー（index.htmlと同じもの）
const VAPID_PUBLIC = 'BKwVoTIlozEFaysyQAqG3wlduDHPZwlmuwAYI1HKkWjL_utxXyYEhEMtxbF47_7Zvu5LPpSqEnRnQPlBfzlV5FE';
const VAPID_EMAIL  = 'mailto:admin@example.com';

exports.sendScheduledNotifications = onSchedule(
  {
    schedule: 'every 1 minutes',
    timeZone: 'Asia/Tokyo',
    region: 'asia-northeast1',
    secrets: [VAPID_PRIVATE_KEY],
  },
  async () => {
    const now = Date.now();

    // ────────────────────────────────────────
    // 1. FCMトークン（Android）を取得
    // ────────────────────────────────────────
    const fcmSnap = await db.collection('fcm_tokens').get();
    const fcmTokens = fcmSnap.docs.map(d => d.data().token).filter(Boolean);

    // ────────────────────────────────────────
    // 2. Web Pushサブスクリプション（iPhone）を取得
    // ────────────────────────────────────────
    const wpSnap = await db.collection('webpush_tokens').get();
    // endpointで重複排除
    const wpMap = new Map();
    wpSnap.docs.forEach(d => {
      const data = d.data();
      if (data.endpoint) wpMap.set(data.endpoint, data);
    });
    const wpSubs = Array.from(wpMap.values());

    if (fcmTokens.length === 0 && wpSubs.length === 0) {
      console.log('送信先なし。スキップ。');
      return;
    }

    // ────────────────────────────────────────
    // 3. app/data から events を取得
    // ────────────────────────────────────────
    const dataSnap = await db.doc('app/data').get();
    if (!dataSnap.exists) return;
    const events = dataSnap.data().events || {};

    const sentRef = db.collection('sent_notifications');
    const sendPromises = [];

    for (const [dateKey, evList] of Object.entries(events)) {
      if (!Array.isArray(evList)) continue;

      for (const ev of evList) {
        if (!Array.isArray(ev.notifDates) || ev.notifDates.length === 0) continue;

        const dateLabel = dateKey.replace(/^(\d+)-(\d+)-(\d+)$/, '$2月$3日');
        const taskLabel = (ev.tasks || []).join('・') || '予定';
        const title = '業務カレンダー';
        const body  = `${dateLabel} ${taskLabel}`;

        ev.notifDates.forEach((nd, ndIdx) => {
          const ts = nd.timestamp;
          if (!ts || typeof ts !== 'number') return;

          const diff = now - ts;
          if (diff < 0 || diff > 2 * 60 * 1000) return;

          const sentKey = `${dateKey}_${ts}_${ev.id || ndIdx}_${ndIdx}`;

          sendPromises.push(
            (async () => {
              const sentDoc = await sentRef.doc(sentKey).get();
              if (sentDoc.exists) return;

              const sendOps = [];

              // ── Android: FCM送信 ──
              if (fcmTokens.length > 0) {
                sendOps.push(
                  messaging.sendEachForMulticast({
                    notification: { title, body },
                    tokens: fcmTokens,
                    android: { notification: { sound: 'default' } },
                  }).then(res => {
                    console.log(`FCM送信: 成功=${res.successCount} 失敗=${res.failureCount}`);
                    // 無効トークン削除
                    const delOps = [];
                    res.responses.forEach((r, i) => {
                      if (!r.success) {
                        const code = r.error?.code || '';
                        if (code.includes('not-registered') || code.includes('invalid-registration-token')) {
                          delOps.push(db.collection('fcm_tokens').doc(fcmTokens[i].slice(0,40)).delete());
                        }
                      }
                    });
                    return Promise.all(delOps);
                  })
                );
              }

              // ── iPhone: Web Push送信 ──
              const vapidPrivate = VAPID_PRIVATE_KEY.value();
              if (wpSubs.length > 0 && vapidPrivate) {
                webpush.setVapidDetails(VAPID_EMAIL, VAPID_PUBLIC, vapidPrivate);
                const payload = JSON.stringify({ title, body, icon: '/icon-192.png' });

                for (const sub of wpSubs) {
                  sendOps.push(
                    webpush.sendNotification(
                      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
                      payload
                    ).catch(err => {
                      // 410 = 無効なサブスクリプション → 削除
                      if (err.statusCode === 410) {
                        const key = sub.endpoint.slice(-40).replace(/[^a-zA-Z0-9]/g, '_');
                        return db.collection('webpush_tokens').doc(key).delete();
                      }
                      console.warn('WebPush送信エラー:', err.statusCode);
                    })
                  );
                }
              }

              await Promise.all(sendOps);

              // 送信済みフラグ
              await sentRef.doc(sentKey).set({
                sentAt: FieldValue.serverTimestamp(),
                dateKey, evId: ev.id || '', ndIdx, title, body,
              });
            })()
          );
        });
      }
    }

    await Promise.all(sendPromises);
    console.log(`処理完了。候補件数: ${sendPromises.length}`);
  }
);
