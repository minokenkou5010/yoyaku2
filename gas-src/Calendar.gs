/**
 * Google カレンダー連携
 * =====================
 * 採用方式: 「会議室共通カレンダー（単一カレンダー）」方式。
 *
 * 理由:
 *   - 管理者は 1 つのカレンダーを共有・閲覧するだけで全会議室の予約状況を把握できる。
 *   - 会議室ごとにカレンダーを分けると、カレンダー作成・権限付与・ID 管理が会議室数だけ増え、
 *     運用負荷とミスが増える。
 *   - 予定タイトルに会議室名を含めるため、単一カレンダーでも会議室の区別は明確。
 *   - 空き判定はスプレッドシート（DB）を正本として行うため、カレンダーを分割する必要がない。
 *
 * カレンダーは setup() 実行時に専用カレンダーを作成し、その ID を
 * Script Properties（PROP.CALENDAR_ID）に保存する。本モジュールはそれを参照する。
 */

/**
 * 会議室共通カレンダーを取得する。未設定なら例外。
 * @return {Calendar}
 */
function getReservationCalendar_() {
  var calId = PropertiesService.getScriptProperties().getProperty(PROP.CALENDAR_ID);
  if (!calId) {
    throw new Error('カレンダーが未設定です。先に setup() を実行してください。');
  }
  var cal = CalendarApp.getCalendarById(calId);
  if (!cal) {
    throw new Error('カレンダー(ID: ' + calId + ')を取得できませんでした。共有設定をご確認ください。');
  }
  return cal;
}

/**
 * 予約に対応する Google カレンダー予定を作成する。
 * @param {Object} reservation - roomName, date, start, end, name, address, phone,
 *   email, eventName, content, attendees, id を持つ
 * @return {string} 作成したイベントの ID
 */
function createCalendarEvent_(reservation) {
  var cal = getReservationCalendar_();
  var startAt = toDate_(reservation.date, reservation.start);
  var endAt = toDate_(reservation.date, reservation.end);

  var title = '【' + reservation.roomName + '】' + (reservation.eventName || '部屋利用');
  var basePriceLine = (typeof reservation.price === 'number')
    ? (reservation.price.toLocaleString() + ' 円（税込）')
    : '窓口確認';
  var description = [
    '施設: ' + FACILITY.name,
    '部屋: ' + reservation.roomName,
    '区分: ' + (reservation.periodLabel || '') + '（' + reservation.start + '〜' + reservation.end + '）',
    'お名前（団体名）: ' + (reservation.name || ''),
    '住所: ' + (reservation.address || ''),
    '連絡先電話番号: ' + (reservation.phone || ''),
    'メールアドレス: ' + (reservation.email || ''),
    '行事名: ' + (reservation.eventName || ''),
    '内容: ' + (reservation.content || ''),
    '予定参加人数: ' + ((reservation.attendees != null) ? reservation.attendees + ' 名' : ''),
    '基本料金: ' + basePriceLine
  ]
    .concat(extrasMailLines_(reservation.extras))
    .concat(['予約ID: ' + reservation.id])
    .join('\n');

  var event = cal.createEvent(title, startAt, endAt, {
    description: description,
    location: FACILITY.name + ' ' + reservation.roomName
  });

  return event.getId();
}

/**
 * 予約に対応するカレンダー予定を削除する。
 * すでに無い場合でもエラーにせず false を返す（キャンセルは継続させる）。
 * @param {string} eventId
 * @return {boolean} 削除できたら true
 */
function deleteCalendarEvent_(eventId) {
  if (!eventId) return false;
  try {
    var cal = getReservationCalendar_();
    var event = cal.getEventById(eventId);
    if (!event) return false;
    event.deleteEvent();
    return true;
  } catch (err) {
    // カレンダー側で既に削除済み等。ログだけ残してキャンセル処理は続行する。
    console.warn('カレンダー予定の削除に失敗: ' + err);
    return false;
  }
}
